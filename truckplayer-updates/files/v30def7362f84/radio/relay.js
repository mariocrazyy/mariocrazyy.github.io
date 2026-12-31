#!/usr/bin/env node
// TruckPlayer proximity radio relay (v2).
//
// One person runs this (the host). It accepts clients two ways:
//   - raw TCP on 0.0.0.0:47915  (same LAN / local test)
//   - WebSocket on 127.0.0.1:47916, which can be published with a Cloudflare quick tunnel
//     (run with --tunnel or TRUCKPLAYER_TUNNEL=1: spawns bin\cloudflared.exe, writes public-url.txt
//     and posts the wss:// address to the ntfy lookup topic so friends find it after a restart).
//
// Protocol (both transports):
//   {"t":"hello","name":"mario","room":"convoy","id":42}
//   {"t":"pos","id":42,"x":-6175.5,"z":2139.0,"open":2,"playing":true}   (open 0..2 windows)
//   {"t":"audio","id":42,"n":320,"sr":16000} followed by exactly n bytes of int16 mono PCM
// On TCP: newline-delimited JSON, audio bytes follow the audio line.
// On WebSocket: JSON control = text frame, audio = binary frame right after the audio text frame.
// Server broadcasts received audio/pos to other clients in the same room, with sender meta attached.

const net = require('net');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 47915);
const WS_PORT = Number(process.env.WS_PORT || 47916);
const TUNNEL = process.env.TRUCKPLAYER_TUNNEL === '1' || process.argv.includes('--tunnel');
const DIR = __dirname;
const URL_FILE = path.join(DIR, 'public-url.txt');

function log(line) {
  const msg = new Date().toISOString() + ' ' + line;
  try { fs.appendFileSync(path.join(DIR, 'relay.log'), msg + '\n'); } catch {}
  if (process.stdout.isTTY) console.log(msg);
}
function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'radio.json'), 'utf8')) || {}; } catch { return {}; }
}

const rooms = new Map(); // room -> Set(session)
function getRoom(name) { let s = rooms.get(name); if (!s) { s = new Set(); rooms.set(name, s); } return s; }

// ---------------- session (one per connected client, transport-agnostic) ----------------
class Session {
  constructor(writeLine, writeFrame) {
    this.writeLine = writeLine;
    this.writeFrame = writeFrame;
    this.room = null;
    this.id = 0;
    this.name = '';
    this.x = 0;
    this.z = 0;
    this.open = 0;
    this.playing = false;
    this.alive = Date.now();
    this.awaitingAudio = null; // { n, sr }
    this.buf = Buffer.alloc(0); // TCP stream buffer
    this.closed = false;
  }
  send(obj) { if (!this.closed) { try { this.writeLine(obj); } catch {} } }
  sendFrame(meta, buf) { if (!this.closed) { try { this.writeFrame(meta, buf); } catch {} } }
  leave() {
    if (this.room && rooms.has(this.room)) {
      const s = rooms.get(this.room);
      s.delete(this);
      for (const c of s) c.send({ t: 'leave', id: this.id });
      if (s.size === 0) rooms.delete(this.room);
    }
    this.room = null;
  }
  close() { this.closed = true; this.leave(); }
  handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    this.alive = Date.now();
    if (msg.t === 'hello') {
      this.leave();
      this.name = String(msg.name || '').slice(0, 40);
      this.room = String(msg.room || 'lobby').slice(0, 80);
      this.id = Number(msg.id) || 0;
      this.playing = false;
      const s = getRoom(this.room);
      s.add(this);
      for (const c of s) {
        if (c === this) continue;
        this.send({ t: 'peer', id: c.id, name: c.name, x: c.x, z: c.z, open: c.open, playing: c.playing });
      }
      for (const c of s) {
        if (c === this) continue;
        c.send({ t: 'peer', id: this.id, name: this.name, x: this.x, z: this.z, open: this.open, playing: this.playing });
      }
      this.send({ t: 'ok', room: this.room, id: this.id });
      return;
    }
    if (msg.t === 'pos') {
      if (Number(msg.id)) this.id = Number(msg.id);
      if (Number.isFinite(Number(msg.x))) this.x = Number(msg.x);
      if (Number.isFinite(Number(msg.z))) this.z = Number(msg.z);
      this.open = Math.max(0, Math.min(2, Math.round(Number(msg.open) || 0)));
      this.playing = !!msg.playing;
      this.name = String(msg.name || this.name || '').slice(0, 40);
      if (!this.room) return;
      const s = rooms.get(this.room);
      if (!s) return;
      const out = { t: 'pos', id: this.id, name: this.name, x: this.x, z: this.z, open: this.open, playing: this.playing };
      for (const c of s) if (c !== this) c.send(out);
      return;
    }
    if (msg.t === 'audio') {
      const n = Math.max(0, Math.min(48000 * 2, Number(msg.n) || 0));
      const sr = Number(msg.sr) || 16000;
      if (n > 0) this.awaitingAudio = { n, sr };
      return;
    }
    if (msg.t === 'ping') { this.send({ t: 'pong' }); return; }
  }
  broadcastAudio(audioBuf, sr) {
    if (!this.room || !this.playing) return;
    const s = rooms.get(this.room);
    if (!s) return;
    const meta = { t: 'audio', id: this.id, name: this.name, x: this.x, z: this.z, open: this.open, sr, n: audioBuf.length };
    for (const c of s) {
      if (c === this) continue;
      c.sendFrame(meta, audioBuf);
    }
  }
  // TCP byte stream (newline JSON + raw audio bytes)
  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.awaitingAudio) {
        if (this.buf.length < this.awaitingAudio.n) return;
        const audio = Buffer.from(this.buf.subarray(0, this.awaitingAudio.n));
        this.buf = this.buf.subarray(this.awaitingAudio.n);
        const sr = this.awaitingAudio.sr;
        this.awaitingAudio = null;
        this.broadcastAudio(audio, sr);
        continue;
      }
      const nl = this.buf.indexOf(0x0a);
      if (nl < 0) { if (this.buf.length > 1024 * 64) this.buf = Buffer.alloc(0); return; }
      let line = this.buf.subarray(0, nl).toString('utf8');
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.buf = this.buf.subarray(nl + 1);
      if (line.trim()) this.handleLine(line);
    }
  }
  // WebSocket messages: complete text or binary frames
  feedText(text) {
    for (const line of text.split('\n')) if (line.trim()) this.handleLine(line.trim());
  }
  feedBinary(payload) {
    if (!this.awaitingAudio) return;
    const need = this.awaitingAudio.n;
    const sr = this.awaitingAudio.sr;
    const audio = payload.length > need ? payload.subarray(0, need) : payload;
    this.awaitingAudio = null;
    if (audio.length === need) this.broadcastAudio(Buffer.from(audio), sr);
  }
}

// ---------------- raw TCP transport ----------------
const tcpServer = net.createServer((sock) => {
  sock.setNoDelay(true);
  const session = new Session(
    (obj) => sock.write(JSON.stringify(obj) + '\n'),
    (meta, buf) => { sock.write(JSON.stringify(meta) + '\n'); sock.write(buf); },
  );
  sock.on('data', (chunk) => session.feed(chunk));
  sock.on('error', () => {});
  sock.on('close', () => session.close());
});
tcpServer.on('error', (e) => log('tcp error: ' + e.message));
tcpServer.listen(PORT, '0.0.0.0', () => log('relay tcp listening on 0.0.0.0:' + PORT));

// ---------------- WebSocket transport (minimal RFC 6455 server) ----------------
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function wsFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}
function setupWs(sock) {
  sock.setNoDelay(true);
  let session = null;
  const sendRaw = (opcode, payload) => { if (!sock.destroyed) sock.write(wsFrame(opcode, payload)); };
  session = new Session(
    (obj) => sendRaw(0x1, Buffer.from(JSON.stringify(obj), 'utf8')),
    (meta, buf) => { sendRaw(0x1, Buffer.from(JSON.stringify(meta), 'utf8')); sendRaw(0x2, buf); },
  );
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '
    + crypto.createHash('sha1').update(sock._wsKey + WS_GUID).digest('base64') + '\r\n\r\n');

  let rbuf = Buffer.alloc(0);
  let frags = null, fragOp = 0;
  const deliver = (opcode, payload) => {
    if (opcode === 0x1) session.feedText(payload.toString('utf8'));
    else if (opcode === 0x2) session.feedBinary(payload);
  };
  sock.on('data', (chunk) => {
    rbuf = rbuf.length ? Buffer.concat([rbuf, chunk]) : chunk;
    for (;;) {
      if (rbuf.length < 2) return;
      const b0 = rbuf[0], b1 = rbuf[1];
      const fin = (b0 & 0x80) !== 0, opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (rbuf.length < 4) return; len = rbuf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (rbuf.length < 10) return; len = Number(rbuf.readBigUInt64BE(2)); off = 10; }
      let mask = null;
      if (masked) { if (rbuf.length < off + 4) return; mask = rbuf.subarray(off, off + 4); off += 4; }
      if (rbuf.length < off + len) return;
      const raw = rbuf.subarray(off, off + len);
      const payload = Buffer.from(raw);
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      rbuf = rbuf.subarray(off + len);
      if (opcode === 0x8) { try { sendRaw(0x8, Buffer.alloc(0)); } catch {} sock.end(); return; }
      if (opcode === 0x9) { sendRaw(0xA, payload); continue; }
      if (opcode === 0xA) continue;
      if (opcode === 0x0) {
        if (frags) { frags.push(payload); if (fin) { const full = Buffer.concat(frags); const op = fragOp; frags = null; fragOp = 0; deliver(op, full); } }
        continue;
      }
      if (fin) { deliver(opcode, payload); }
      else { fragOp = opcode; frags = [payload]; }
    }
  });
  sock.on('error', () => {});
  sock.on('close', () => session.close());
}

const UPDATE_DIR = path.join(DIR, 'update');
const UPDATE_FILES = path.join(UPDATE_DIR, 'files');
function serveUpdate(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return true; }
  if (pathname === '/update/manifest.json') {
    let body;
    try { body = fs.readFileSync(path.join(UPDATE_DIR, 'manifest.json')); } catch { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"no update published"}'); return true; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }
  if (pathname.startsWith('/update/file/')) {
    let rel;
    try { rel = decodeURIComponent(pathname.slice('/update/file/'.length)); } catch { res.writeHead(400); res.end(); return true; }
    if (!rel || rel.includes('..') || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')) { res.writeHead(400); res.end(); return true; }
    const full = path.resolve(UPDATE_FILES, rel);
    if (!full.startsWith(UPDATE_FILES + path.sep)) { res.writeHead(400); res.end(); return true; }
    let st;
    try { st = fs.statSync(full); } catch { res.writeHead(404); res.end(); return true; }
    if (!st.isFile()) { res.writeHead(404); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') { res.end(); return true; }
    const stream = fs.createReadStream(full);
    stream.on('error', () => { try { res.destroy(); } catch {} });
    stream.pipe(res);
    return true;
  }
  return false;
}

const httpServer = http.createServer((req, res) => {
  let pathname = req.url || '/';
  try { pathname = new URL(pathname, 'http://127.0.0.1').pathname; } catch {}
  if (pathname.startsWith('/update/')) { if (serveUpdate(req, res, pathname)) return; }
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, publicUrl: publicUrl || null }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('TruckPlayer radio relay (WebSocket endpoint; connect with the TruckPlayer radio helper)\n');
});
httpServer.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { sock.destroy(); return; }
  sock._wsKey = key;
  setupWs(sock);
});
httpServer.on('error', (e) => log('ws error: ' + e.message));
httpServer.listen(WS_PORT, '127.0.0.1', () => log('relay websocket listening on 127.0.0.1:' + WS_PORT));

// ---------------- public tunnel (localtunnel, --tunnel) ----------------
// Publishes the WebSocket endpoint (127.0.0.1:47916) as wss://<name>.loca.lt with no router setup.
// Writes the address to public-url.txt and posts it to the ntfy lookup topic (radio.json lookupTopic),
// so helpers with "relay": "auto" find it automatically even after a restart.
let publicUrl = '';
let tunnel = null;
async function announcePublicUrl(url) {
  const cfg = readConfig();
  const topic = cfg.lookupTopic;
  if (!topic) return;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch('https://ntfy.sh/' + encodeURIComponent(topic), { method: 'POST', body: url, headers: { 'Title': 'TruckPlayer relay' } });
      if (r.ok) { log('announced relay url to lookup topic ' + topic); return; }
    } catch {}
    await new Promise((r) => setTimeout(r, 2500));
  }
  log('could not announce relay url to lookup topic');
}
async function startTunnel() {
  let lt;
  try { lt = require(path.join(DIR, 'bin', 'node_modules', 'localtunnel')); }
  catch (e) { log('localtunnel module missing in bin/node_modules: ' + e.message); return; }
  try {
    const t = await lt({ port: WS_PORT });
    tunnel = t;
    const httpsUrl = String(t.url);
    t.on('close', () => {
      if (tunnel !== t) return;
      tunnel = null; publicUrl = '';
      log('tunnel closed, reconnecting in 3s');
      setTimeout(startTunnel, 3000);
    });
    t.on('error', (e) => log('tunnel error: ' + (e && e.message)));
    // wait until the public address really reaches our /health
    let ok = false;
    for (let i = 0; i < 20; i++) {
      if (tunnel !== t) return;
      try {
        const r = await fetch(httpsUrl + '/health', { signal: AbortSignal.timeout(6000) });
        if (r.ok) { ok = true; break; }
      } catch {}
      await new Promise((res) => setTimeout(res, 1500));
    }
    if (!ok || tunnel !== t) { log('tunnel address not reachable: ' + httpsUrl); try { t.close(); } catch {} return; }
    publicUrl = httpsUrl.replace(/^https:/i, 'wss:');
    try { fs.writeFileSync(URL_FILE, publicUrl + '\n'); } catch {}
    log('public tunnel: ' + publicUrl);
    announcePublicUrl(publicUrl);
  } catch (e) {
    log('tunnel start failed: ' + (e && e.message) + ', retrying in 5s');
    setTimeout(startTunnel, 5000);
  }
}
function stopTunnel() { try { tunnel && tunnel.close(); } catch {} tunnel = null; }
process.on('exit', stopTunnel);
process.on('SIGINT', () => { stopTunnel(); process.exit(0); });
process.on('SIGTERM', () => { stopTunnel(); process.exit(0); });

if (TUNNEL) startTunnel();
else log('tunnel off (pass --tunnel to publish a public wss:// address)');
log('relay ready (rooms are created on demand)');
