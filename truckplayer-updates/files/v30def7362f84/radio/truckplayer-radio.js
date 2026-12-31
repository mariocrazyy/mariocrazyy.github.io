#!/usr/bin/env node
// TruckPlayer proximity radio (v2).
//
//  SENDER : the TruckPlayer player pages (YouTube, YouTube Music, Spotify) tap their own audio in the page
//           (cab_sound.js) and POST it here on http://127.0.0.1:<tapPort>/tap. No system-wide capture, no mic:
//           only the music playing in TruckPlayer is sent, and only while it is actually playing.
//  POSITION: the cabin page posts the truck's map position on http://127.0.0.1:<tapPort>/pos (from the game
//           telemetry). Windows come from truckplayer-keys.exe (Insert/Delete/PgUp/PgDn) on 127.0.0.1:47913/state.
//  NETWORK : this helper connects to the relay (radio.json "relay", default 127.0.0.1:47915) and joins the room.
//           Audio goes out as 16 kHz mono PCM frames (80 ms each) tagged with the sender's position and windows.
//  RECEIVER: frames from other people in the room are mixed here and played with ffplay; each person is faded
//           by distance (nearby loud, far quiet, silent past their range) and coloured by their windows:
//             windows up   -> silent (nothing leaves the truck)
//             1 window     -> medium, about 90 m
//             2 windows    -> clear and far, about 180 m
//           No positions known (e.g. sitting in a menu) -> treated as right next to you.
//
// Config: radio.json next to this file (relay host:port, room, name, send, receive, id).
// Usage : node truckplayer-radio.js [--relay host:port] [--room convoy] [--name mario]

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const os = require('os');
const { spawn } = require('child_process');

const CFG_DIR = __dirname;
const CFG_PATH = path.join(CFG_DIR, 'radio.json');
const LOG_PATH = path.join(CFG_DIR, 'radio.log');
const KEYS_URL = process.env.TRUCKPLAYER_KEYS_URL || 'http://127.0.0.1:47913/state';
const MIX_OUT = process.env.TRUCKPLAYER_MIX_OUT || '';
const NO_FFPLAY = process.env.TRUCKPLAYER_NO_FFPLAY === '1';
const FFPROBES = [
  path.join(CFG_DIR, 'bin', 'ffplay.exe'),
  path.join(CFG_DIR, 'bin', 'ffplay'),
];

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
function log(line) {
  const msg = new Date().toISOString() + ' ' + line;
  try { fs.appendFileSync(LOG_PATH, msg + '\n'); } catch {}
  console.log(msg);
}
function clampOpen(v) { return Math.max(0, Math.min(2, Math.round(Number(v) || 0))); }
function numOrNull(v) { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n; }

// ---------------- config ----------------
let cfg = { relay: '127.0.0.1:47915', room: 'convoy', name: '', send: true, receive: true, id: 0, tapPort: 47914 };
try { Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'))); } catch {}
cfg.relay = arg('relay', process.env.TRUCKPLAYER_RELAY || cfg.relay || '127.0.0.1:47915');
cfg.room = arg('room', process.env.TRUCKPLAYER_ROOM || cfg.room || 'convoy');
if (!cfg.name) cfg.name = os.userInfo().username || 'driver';
if (!Number(cfg.id) || Number(cfg.id) <= 0) cfg.id = 100000 + Math.floor(Math.random() * 899999);
cfg.tapPort = Math.max(1024, Math.min(65535, Number(process.env.TRUCKPLAYER_TAP_PORT || cfg.tapPort || 47914)));
cfg.send = cfg.send !== false && cfg.send !== 'false';
cfg.receive = cfg.receive !== false && cfg.receive !== 'false';
try { fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2) + '\n'); } catch {}
const SR = 16000;                 // radio sample rate (mono int16 over the wire)
const OUT_RATE = 16000;           // mixer output rate (stereo float32 to ffplay)
const MIX_FRAMES = 640;           // 40 ms
const CHUNK_BYTES = SR * 2 * 0.08; // 80 ms of mono int16 = 2560 bytes

// ---------------- shared state ----------------
const tap = { buf: Buffer.alloc(0), lastAt: 0, open: 0, dropped: 0 };
let lastPos = null;   // { x, z, h, at }
let keys = { open: 0, running: false, foreground: false, at: 0 };
let connected = false;
let sock = null;
let ws = null;
let currentTarget = '';
let reconnectTimer = null;
let sockBuf = Buffer.alloc(0);
let awaiting = null;
let lastPosSent = 0;
let lastPlayingSent = null;
let lastOpenSent = null;
let lastXSent = null;
let lastZSent = null;
// Per-app boost settings posted by the cabin page (Safari's pages poll this: their webviews can't be
// messaged with a boost command, so the page script reads it here). { gain, bass, at }
const boostState = {};

function playing() { return Date.now() - tap.lastAt < 800; }
function position() {
  if (!lastPos) return null;
  if (Date.now() - lastPos.at > 20000) return null;
  return lastPos;
}
function windowOpen() {
  if (Date.now() - keys.at < 4000) return keys.open;
  return tap.open;
}
function stateSnapshot() {
  const p = position();
  return {
    x: p ? p.x : null,
    z: p ? p.z : null,
    open: clampOpen(windowOpen()),
    playing: playing() && connected && cfg.send,
  };
}

// ---------------- HTTP input from the pages (tap audio + position) ----------------
function readBody(req, maxBytes) {
  return new Promise((resolve) => {
    const chunks = []; let size = 0; let over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > maxBytes) { over = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}
function ingestTap(body, url) {
  const sr = Math.max(8000, Math.min(48000, Number(url.searchParams.get('sr')) || 32000));
  const ch = Math.max(1, Math.min(2, Number(url.searchParams.get('ch')) || 2));
  tap.open = clampOpen(url.searchParams.get('open'));
  const frameBytes = 2 * ch;
  const frames = Math.floor(body.length / frameBytes);
  if (frames <= 0) return;
  if (sr === SR) {
    const out = Buffer.alloc(frames * 2);
    if (ch === 1) body.copy(out, 0, 0, frames * 2);
    else for (let i = 0; i < frames; i++) out.writeInt16LE((body.readInt16LE(i * 4) + body.readInt16LE(i * 4 + 2)) >> 1, i * 2);
    tap.buf = tap.buf.length ? Buffer.concat([tap.buf, out]) : out;
  } else {
    const outN = Math.floor(frames * SR / sr);
    if (outN <= 0) return;
    const ratio = sr / SR;
    const out = Buffer.alloc(outN * 2);
    for (let i = 0; i < outN; i++) {
      const a = Math.min(frames - 1, Math.floor(i * ratio));
      const v = ch === 2 ? (body.readInt16LE(a * 4) + body.readInt16LE(a * 4 + 2)) >> 1 : body.readInt16LE(a * 2);
      out.writeInt16LE(v, i * 2);
    }
    tap.buf = tap.buf.length ? Buffer.concat([tap.buf, out]) : out;
  }
  const max = SR * 2 * 2; // never keep more than 2 s
  if (tap.buf.length > max) { tap.dropped += tap.buf.length - max; tap.buf = tap.buf.subarray(tap.buf.length - max); }
  tap.lastAt = Date.now();
}

const server = http.createServer(async (req, res) => {
  cors(res);
  let url;
  try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); res.end(); return; }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  if (req.method === 'POST' && url.pathname === '/tap') {
    const body = await readBody(req, 512 * 1024);
    if (body) ingestTap(body, url);
    res.writeHead(204); res.end();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/pos') {
    const body = await readBody(req, 4096);
    try {
      const p = JSON.parse((body || Buffer.alloc(0)).toString('utf8'));
      const x = numOrNull(p.x), z = numOrNull(p.z);
      if (x !== null && z !== null) lastPos = { x, z, h: Number(p.h) || 0, at: Date.now() };
    } catch {}
    res.writeHead(204); res.end();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/boost') {
    const body = await readBody(req, 4096);
    try {
      const p = JSON.parse((body || Buffer.alloc(0)).toString('utf8'));
      const app = String(p.app || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
      if (app) {
        const gain = Math.min(5, Math.max(0.5, Number(p.gain) || 1));
        const bass = Math.min(128, Math.max(0, Math.round(Number(p.bass) || 0)));
        boostState[app] = { gain, bass: bass > 0 ? Math.max(24, bass) : 0, at: Date.now() };
      }
    } catch {}
    res.writeHead(204); res.end();
    return;
  }
  if (req.method === 'GET' && url.pathname === '/boost') {
    const app = String(url.searchParams.get('app') || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');
    const cur = boostState[app];
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(cur ? { app, gain: cur.gain, bass: cur.bass } : { app, gain: 1, bass: 0 }));
    return;
  }
  if (url.pathname === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true, pid: process.pid, relay: cfg.relay, relayTarget: currentTarget || null, lookup: LOOKUP_URL ? true : false, connected, room: cfg.room, name: cfg.name, id: cfg.id,
      send: cfg.send, receive: cfg.receive, playing: playing(), tapAgeMs: tap.lastAt ? Date.now() - tap.lastAt : null,
      pos: position(), keys: { open: windowOpen(), fresh: Date.now() - keys.at < 4000 }, boosts: boostState,
      peers: [...peers.values()].map((p) => ({ id: p.id, name: p.name, x: p.x, z: p.z, open: p.open, playing: p.playing })),
    }));
    return;
  }
  res.writeHead(404); res.end('TruckPlayer radio helper');
});
server.on('error', (e) => log('http ' + e.message));
server.listen(cfg.tapPort, '127.0.0.1', () => log('helper http on 127.0.0.1:' + cfg.tapPort));

// ---------------- windows from the keys helper ----------------
async function pollKeys() {
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 700);
    const r = await fetch(KEYS_URL, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(tm);
    if (r.ok) {
      const st = await r.json();
      keys = { open: clampOpen(st.open), running: !!st.running, foreground: !!st.foreground, at: Date.now() };
      return;
    }
  } catch {}
  // fall back to the state file the helper also writes
  try {
    const st = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ui', 'winstate.json'), 'utf8'));
    keys = { open: clampOpen(st.open), running: !!st.running, foreground: !!st.foreground, at: Date.now() };
  } catch {}
}
setInterval(pollKeys, 1000);
pollKeys();

// ---------------- relay connection ----------------
// relay can be:
//   "127.0.0.1:47915"      raw TCP (host / LAN)
//   "wss://xxx.trycloudflare.com"  WebSocket through a public tunnel
//   "auto" (with "lookupTopic")    find the current tunnel url via ntfy.sh
const LOOKUP_URL = cfg.lookupTopic ? 'https://ntfy.sh/' + encodeURIComponent(cfg.lookupTopic) + '/raw?poll=1' : '';
const USE_AUTO = /^wss?:\/\//i.test(cfg.relay) || String(cfg.relay).toLowerCase() === 'auto';
function isWsUrl(v) { return /^wss?:\/\//i.test(String(v || '')); }
function parseTcp(target) {
  const t = String(target || '127.0.0.1:47915').replace(/^tcp:\/\//i, '').replace(/^.*:\/\//, '');
  const i = t.lastIndexOf(':');
  return { host: i > 0 ? t.slice(0, i) : '127.0.0.1', port: Number(i > 0 ? t.slice(i + 1) : t) || 47915 };
}
async function lookupRelay() {
  if (!LOOKUP_URL) return null;
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch(LOOKUP_URL, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(tm);
    if (!r.ok) return null;
    const text = await r.text();
    const lines = text.split(/\r?\n/).map((x) => x.trim()).filter((x) => /^wss?:\/\//i.test(x));
    return lines.length ? lines[lines.length - 1] : null;
  } catch { return null; }
}
function sendLine(obj) {
  if (!connected) return;
  try {
    if (ws) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
    else if (sock) sock.write(JSON.stringify(obj) + '\n');
  } catch {}
}
function sendFrameLines(meta, buf) {
  if (!connected) return;
  try {
    if (ws) { if (ws.readyState === 1) { ws.send(JSON.stringify(meta)); ws.send(buf); } }
    else if (sock) { sock.write(JSON.stringify(meta) + '\n'); sock.write(buf); }
  } catch {}
}
function sendPos(force) {
  const s = stateSnapshot();
  const now = Date.now();
  const changed = s.playing !== lastPlayingSent || s.open !== lastOpenSent || s.x !== lastXSent || s.z !== lastZSent;
  if (!force && !changed && now - lastPosSent < 700) return;
  lastPosSent = now; lastPlayingSent = s.playing; lastOpenSent = s.open; lastXSent = s.x; lastZSent = s.z;
  sendLine({ t: 'pos', id: cfg.id, name: cfg.name, x: s.x, z: s.z, open: s.open, playing: s.playing });
}
function markConnected(label) {
  connected = true;
  log('connected to relay ' + label + ' (room ' + cfg.room + ', name ' + cfg.name + ', id ' + cfg.id + ')');
  sendLine({ t: 'hello', id: cfg.id, name: cfg.name, room: cfg.room });
  lastPlayingSent = lastOpenSent = lastXSent = lastZSent = null;
  sendPos(true);
}
function scheduleReconnect(ms) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connectRelay(); }, ms);
}
function handleDisconnected(what) {
  connected = false; awaiting = null;
  log(what + ', retrying in 2s');
  scheduleReconnect(2000);
}
function connectTcp(target) {
  const { host, port } = parseTcp(target);
  sockBuf = Buffer.alloc(0); awaiting = null; ws = null;
  const s = net.connect(port, host);
  sock = s;
  s.setNoDelay(true);
  s.on('connect', () => { if (sock === s) markConnected(host + ':' + port); });
  s.on('data', (chunk) => {
    if (sock !== s) return;
    sockBuf = sockBuf.length ? Buffer.concat([sockBuf, chunk]) : chunk;
    pump();
  });
  s.on('error', (e) => { if (!s._said) { s._said = true; log('relay error: ' + e.message); } });
  s.on('close', () => {
    if (sock !== s) return;
    sock = null;
    handleDisconnected(connected ? 'relay disconnected (' + host + ':' + port + ')' : 'relay unreachable (' + host + ':' + port + ')');
  });
}
function connectWs(url) {
  awaiting = null; sock = null;
  let w;
  try { w = new WebSocket(url); } catch (e) { log('relay ws bad url: ' + e.message); scheduleReconnect(3000); return; }
  ws = w;
  w.binaryType = 'arraybuffer';
  let opened = false;
  const failTimer = setTimeout(() => { if (!opened && ws === w) { log('relay ws connect timeout'); try { w.close(); } catch {} } }, 15000);
  w.addEventListener('open', () => {
    if (ws !== w) return;
    opened = true; clearTimeout(failTimer);
    markConnected(url);
  });
  w.addEventListener('message', (ev) => {
    if (ws !== w) return;
    if (typeof ev.data === 'string') {
      for (const line of ev.data.split('\n')) {
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        handleRelayMsg(msg);
      }
    } else if (awaiting) {
      const m = awaiting; awaiting = null;
      let buf;
      if (ev.data instanceof ArrayBuffer) buf = Buffer.from(ev.data);
      else if (ArrayBuffer.isView(ev.data)) buf = Buffer.from(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength);
      else buf = Buffer.from(ev.data);
      onPeerAudio(m, buf.subarray(0, Math.min(buf.length, m.n)));
    }
  });
  w.addEventListener('error', () => {});
  w.addEventListener('close', () => {
    clearTimeout(failTimer);
    if (ws !== w) return;
    ws = null;
    handleDisconnected(opened ? 'relay disconnected (' + url + ')' : 'relay unreachable (' + url + ')');
  });
}
async function connectRelay() {
  let target = cfg.relay;
  if (USE_AUTO) {
    const found = await lookupRelay();
    if (found) target = found;
    else if (!isWsUrl(target)) target = '';
  }
  if (!target) { log('relay address not known yet, retrying in 3s'); scheduleReconnect(3000); return; }
  currentTarget = target;
  if (isWsUrl(target)) connectWs(target); else connectTcp(target);
}
function handleRelayMsg(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'audio') {
    const n = Math.max(0, Math.min(48000 * 2, Number(msg.n) || 0));
    if (n > 0) awaiting = { n, sr: Number(msg.sr) || SR, id: Number(msg.id) || 0, name: String(msg.name || ''), x: numOrNull(msg.x), z: numOrNull(msg.z), open: clampOpen(msg.open) };
    return;
  }
  if (msg.t === 'pos' || msg.t === 'peer') {
    const id = Number(msg.id) || 0;
    if (!id || id === cfg.id) return;
    const p = peers.get(id) || { id };
    p.name = String(msg.name || p.name || '');
    if (msg.x !== null && msg.x !== undefined) p.x = numOrNull(msg.x);
    if (msg.z !== null && msg.z !== undefined) p.z = numOrNull(msg.z);
    p.open = clampOpen(msg.open);
    p.playing = !!msg.playing;
    p.last = Date.now();
    peers.set(id, p);
    return;
  }
  if (msg.t === 'leave') { const id = Number(msg.id) || 0; peers.delete(id); peerAudio.delete(id); }
}
function pump() {
  for (;;) {
    if (awaiting) {
      if (sockBuf.length < awaiting.n) return;
      const audio = sockBuf.subarray(0, awaiting.n);
      sockBuf = sockBuf.subarray(awaiting.n);
      const m = awaiting; awaiting = null;
      onPeerAudio(m, audio);
      continue;
    }
    const nl = sockBuf.indexOf(0x0a);
    if (nl < 0) { if (sockBuf.length > 65536) sockBuf = Buffer.alloc(0); return; }
    const line = sockBuf.subarray(0, nl).toString('utf8').replace(/\r$/, '');
    sockBuf = sockBuf.subarray(nl + 1);
    if (!line.trim()) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    handleRelayMsg(msg);
  }
}

// ---------------- sender: tap -> relay ----------------
setInterval(() => {
  if (!connected || !cfg.send) { if (tap.buf.length) tap.buf = Buffer.alloc(0); return; }
  sendPos(false);
  if (!playing()) return;
  if (windowOpen() === 0) { tap.buf = Buffer.alloc(0); return; } // windows fully closed: nothing goes out
  let burst = 0;
  while (tap.buf.length >= CHUNK_BYTES && burst < 2) {
    const chunk = tap.buf.subarray(0, CHUNK_BYTES);
    tap.buf = tap.buf.subarray(CHUNK_BYTES);
    sendFrameLines({ t: 'audio', id: cfg.id, name: cfg.name, sr: SR, n: chunk.length }, chunk);
    burst++;
  }
}, 40);

// ---------------- receiver: peers -> mix -> ffplay ----------------
const peers = new Map();        // id -> { id, name, x, z, open, playing, last }
const peerAudio = new Map();    // id -> { buf: Int16Array/Float32Array queue, lp, last, open }

function onPeerAudio(meta, buf) {
  const id = meta.id || 0;
  if (!id || id === cfg.id) return;
  const p = peers.get(id) || { id };
  p.name = meta.name || p.name || '';
  if (meta.x !== null) p.x = meta.x;
  if (meta.z !== null) p.z = meta.z;
  p.open = clampOpen(meta.open);
  p.playing = true;
  p.last = Date.now();
  peers.set(id, p);

  const sr = meta.sr || SR;
  const nSrc = Math.floor(buf.length / 2);
  if (nSrc <= 0) return;
  let a = peerAudio.get(id);
  if (!a) { a = { q: new Float32Array(0), lp: 0, smooth: 0, last: 0 }; peerAudio.set(id, a); }
  const n = sr === SR ? nSrc : Math.max(1, Math.floor(nSrc * SR / sr));
  const f = new Float32Array(n);
  if (sr === SR) {
    for (let i = 0; i < n; i++) f[i] = buf.readInt16LE(i * 2) / 32768;
  } else {
    const ratio = sr / SR;
    for (let i = 0; i < n; i++) f[i] = buf.readInt16LE(Math.min(nSrc - 1, Math.floor(i * ratio)) * 2) / 32768;
  }
  if (f.length) {
    const nq = new Float32Array(a.q.length + f.length);
    nq.set(a.q); nq.set(f, a.q.length);
    a.q = nq;
  }
  a.open = p.open; a.last = Date.now();
  // keep at most ~1 s buffered per peer (drop the oldest)
  const max = SR;
  if (a.q.length > max) a.q = a.q.subarray(a.q.length - max);
}

function peerGain(p, a) {
  const open = a.open !== undefined ? a.open : clampOpen(p.open);
  if (open === 0) return { gain: 0, open }; // both windows up: no sound leaves the truck
  const range = open === 1 ? 20 : 35; // next-to-someone distances (meters)
  const me = position();
  // No reliable positions = don't blast across the map; stay silent until both sides report position.
  if (!me || p.x === null || p.x === undefined || p.z === null || p.z === undefined) return { gain: 0, open, unknown: true };
  const d = Math.hypot(p.x - me.x, p.z - me.z);
  if (d >= range) return { gain: 0, open, d };
  if (d <= 2) return { gain: 1, open, d };
  const t = (d - 2) / (range - 2);
  // smooth curve: loud when close, fades out before the edge
  return { gain: Math.max(0, (1 - t) * (1 - t)), open, d };
}
// one-pole lowpass coefficient by sender's open windows: 0 = muffled (closed), 1 = half open, 2 = clear
const LP_COEF = [0.055, 0.24, 0.82];
const MASTER = 0.55; // overall receive level (keeps it from blasting/clipping)
function softClip(v) {
  // gentle limiter: linear near 0, smoothly saturates instead of hard-clipping
  const a = Math.abs(v);
  if (a <= 0.8) return v;
  const t = (a - 0.8) / 0.8; // 0.. at 1.6
  const s = 0.8 + 0.2 * (t / (1 + t)); // approaches 1.0 smoothly
  return v < 0 ? -s : s;
}

const mixL = new Float32Array(MIX_FRAMES);
const mixR = new Float32Array(MIX_FRAMES);
let nextMixAt = Date.now();
function mixTick() {
  const now = Date.now();
  if (now + 10 < nextMixAt) return;
  if (now - nextMixAt > 400) nextMixAt = now; // fell behind: don't burst
  nextMixAt = Math.max(nextMixAt + 40, now - 20);
  mixL.fill(0); mixR.fill(0);
  for (const [id, p] of peers) {
    if (now - (p.last || 0) > 12000) { peers.delete(id); peerAudio.delete(id); continue; }
    if (now - (p.last || 0) > 900) continue; // not sending right now (paused / gone quiet)
    const a = peerAudio.get(id);
    if (!a || a.q.length === 0) continue;
    if (now - (a.last || 0) > 700) { a.q = new Float32Array(0); continue; }
    const gg = peerGain(p, a);
    const target = gg.gain * MASTER;
    if (typeof a.smooth !== 'number') a.smooth = 0;
    const coef = LP_COEF[gg.open];
    const n = Math.min(MIX_FRAMES, a.q.length);
    for (let i = 0; i < MIX_FRAMES; i++) {
      const x = i < n ? a.q[i] : 0;
      a.lp += coef * (x - a.lp);
      // smooth gain changes to avoid clicks/jumps
      a.smooth += (target - a.smooth) * 0.08;
      const v = a.lp * a.smooth;
      mixL[i] += v; mixR[i] += v;
    }
    a.q = a.q.subarray(n);
  }
  // soft-limit the final mix so it never clips (prevents harsh/cutting distortion)
  for (let i = 0; i < MIX_FRAMES; i++) { mixL[i] = softClip(mixL[i]); mixR[i] = softClip(mixR[i]); }
  writeMix();
}

// ffplay playback of the mix
let player = null;
let playerBackoff = 0;
function findFfplay() {
  for (const p of FFPROBES) { try { if (fs.existsSync(p)) return p; } catch {} }
  return 'ffplay';
}
function startPlayer() {
  if (!cfg.receive || player || NO_FFPLAY) return;
  if (Date.now() < playerBackoff) return;
  const exe = findFfplay();
  try {
    const pr = spawn(exe, ['-hide_banner', '-loglevel', 'error', '-nodisp', '-autoexit', '-fflags', 'nobuffer', '-f', 'f32le', '-ar', String(OUT_RATE), '-ch_layout', 'stereo', '-i', 'pipe:0'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    player = pr;
    pr.on('error', (e) => { log('ffplay error: ' + e.message); player = null; playerBackoff = Date.now() + 3000; });
    pr.on('exit', () => { if (player === pr) player = null; playerBackoff = Date.now() + 800; });
    pr.stdin.on('error', () => {});
    log('audio output started (' + path.basename(exe) + ')');
  } catch (e) { log('player spawn failed: ' + e.message); player = null; playerBackoff = Date.now() + 3000; }
}
function writeMix() {
  if (!cfg.receive) return;
  if (!player) startPlayer();
  const out = Buffer.alloc(MIX_FRAMES * 2 * 4);
  let o = 0;
  for (let i = 0; i < MIX_FRAMES; i++) {
    const l = Math.max(-1, Math.min(1, mixL[i]));
    const r = Math.max(-1, Math.min(1, mixR[i]));
    out.writeFloatLE(l, o); out.writeFloatLE(r, o + 4); o += 8;
  }
  try {
    if (MIX_OUT) fs.appendFileSync(MIX_OUT, out);
    if (player && player.stdin.writable) player.stdin.write(out);
  } catch {}
}
setInterval(mixTick, 40);
if (cfg.receive) startPlayer();

// ---------------- go ----------------
connectRelay();
log('radio helper running: relay ' + cfg.relay + (LOOKUP_URL ? ' (lookup on)' : '') + ', room ' + cfg.room + ', name ' + cfg.name + ', send ' + cfg.send + ', receive ' + cfg.receive + ', tap 127.0.0.1:' + cfg.tapPort);
