#!/usr/bin/env node
// TruckPlayer updater (FRIEND side, one click via Update-TruckPlayer.bat).
// Fetches the published manifest (GitHub Pages, https://mariosnet.mooo.com/truckplayer-updates),
// compares it with the local files, downloads only what changed, checks every file's SHA-256,
// backs up the old files, replaces them, and restarts the radio helper / TruckPlayer.
//
// Usage: node update.js [--check] [--force] [--no-restart]
//   --check      only say whether an update is available
//   --force      re-download every file even if it matches
//   --no-restart don't touch any running process (testing)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const ROOT = path.resolve(__dirname, '..');
const RADIO_DIR = __dirname;
const DEFAULT_UPDATE_BASE = 'https://mariosnet.mooo.com/truckplayer-updates';
const args = process.argv.slice(2);
const flag = (n) => args.includes('--' + n);
const CHECK_ONLY = flag('check');
const FORCE = flag('force');
const NO_RESTART = flag('no-restart') || process.env.TRUCKPLAYER_UPDATE_NO_RESTART === '1';

function say(s) { try { console.log(s); } catch {} }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function abs(rel) { return path.join(ROOT, ...rel.split('/')); }
async function sha256File(p) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(p)) h.update(c);
  return h.digest('hex');
}

// ---------------- locate the published update feed ----------------
function resolveBase() {
  if (process.env.TRUCKPLAYER_UPDATE_URL) return String(process.env.TRUCKPLAYER_UPDATE_URL).replace(/\/+$/, '');
  const cfg = readJson(path.join(RADIO_DIR, 'radio.json')) || {};
  if (typeof cfg.updateUrl === 'string' && /^https?:\/\//i.test(cfg.updateUrl)) return cfg.updateUrl.replace(/\/+$/, '');
  return DEFAULT_UPDATE_BASE;
}

async function fetchManifest(base) {
  let lastErr = '';
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(base + '/manifest.json?ts=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (r.status === 404) throw new Error('no update has been published yet');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const m = await r.json();
      if (!m || !m.version || !Array.isArray(m.files)) throw new Error('bad manifest');
      return m;
    } catch (e) { lastErr = (e && e.message) || String(e); await sleep(1200); }
  }
  throw new Error('could not reach ' + base + ' (' + lastErr + ')');
}

// ---------------- process helpers ----------------
function isRunning(image) {
  try {
    const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq ' + image, '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    return String(r.stdout || '').toLowerCase().includes(image.toLowerCase());
  } catch { return false; }
}
function killImage(image) {
  try { spawnSync('taskkill', ['/IM', image, '/F'], { windowsHide: true, timeout: 8000, stdio: 'ignore' }); } catch {}
}
function spawnDetached(exe, opts) {
  try {
    const p = spawn(exe, [], Object.assign({ detached: true, stdio: 'ignore', windowsHide: false }, opts || {}));
    p.on('error', () => {});
    p.unref();
    return true;
  } catch { return false; }
}
function getHelperPid(port) {
  return new Promise((resolve) => {
    try {
      const req = require('http').get({ host: '127.0.0.1', port: port || 47914, path: '/status', timeout: 1200 }, (res) => {
        let b = ''; res.on('data', (c) => b += c);
        res.on('end', () => { try { const j = JSON.parse(b); resolve(Number(j.pid) || 0); } catch { resolve(0); } });
      });
      req.on('error', () => resolve(0));
      req.on('timeout', () => { req.destroy(); resolve(0); });
    } catch { resolve(0); }
  });
}
function findRadioPids() {
  // every node process running truckplayer-radio.js from THIS install (bin node or system node)
  const binNode = path.join(RADIO_DIR, 'bin', 'node.exe').toLowerCase();
  const ps = "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -match 'truckplayer-radio\\.js' -and ($_.ExecutablePath.ToLower() -eq '" + binNode.replace(/'/g, "''") + "' -or $_.ExecutablePath.ToLower() -eq 'node.exe') } | ForEach-Object { [string]$_.ProcessId }";
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
    return String(r.stdout || '').split(/\s+/).map((x) => Number(x)).filter((x) => x > 0);
  } catch { return []; }
}
async function restartRadio() {
  const cfg = readJson(path.join(RADIO_DIR, 'radio.json')) || {};
  const port = Number(cfg.tapPort) || 47914;
  let pids = findRadioPids();
  if (!pids.length) { const pid = await getHelperPid(port); if (pid > 0) pids = [pid]; }
  for (const pid of pids) { try { process.kill(pid); } catch {} }
  if (pids.length) await sleep(900);
  const vbs = path.join(RADIO_DIR, 'start-radio-hidden.vbs');
  if (!fs.existsSync(vbs)) return;
  try {
    const p = spawn('wscript.exe', ['//nologo', vbs], { cwd: RADIO_DIR, detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', () => {}); p.unref();
  } catch {}
}

// ---------------- apply files ----------------
function backupAndReplace(tmp, f) {
  const target = abs(f.path);
  const backup = path.join(RADIO_DIR, 'update-backup', ...f.path.split('/'));
  try {
    if (fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      try { fs.copyFileSync(target, backup); } catch {}
    }
  } catch {}
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try { fs.renameSync(tmp, target); return true; }
  catch (e) { /* fall through */ }
  try {
    // rename over existing can fail on Windows for some locked/readonly files: copy, then remove tmp
    fs.copyFileSync(tmp, target);
    try { fs.unlinkSync(tmp); } catch {}
    return true;
  } catch (e) {
    lastReplaceError = (e && e.code) || String(e);
    return false;
  }
}
let lastReplaceError = '';

async function main() {
  say('TruckPlayer updater');
  say('Install: ' + ROOT);
  const base = resolveBase();
  say('Update feed: ' + base);
  const manifest = await fetchManifest(base);
  say('Latest version: ' + manifest.version + ' (' + manifest.count + ' files)');

  const todo = [];
  for (const f of manifest.files) {
    if (typeof f.path !== 'string' || f.path.includes('..') || f.path.startsWith('/')) continue;
    const local = abs(f.path);
    let same = false;
    try {
      const st = fs.statSync(local);
      if (!FORCE && st.isFile() && st.size === f.size) same = (await sha256File(local)) === f.sha256;
    } catch {}
    if (!same) todo.push(f);
  }

  if (!todo.length) {
    say('Already up to date. Nothing to do.');
    return 0;
  }
  say(todo.length + ' file(s) to update:');
  for (const f of todo) say('  ' + f.path + '  (' + Math.max(1, Math.round(f.size / 1024)) + ' KB)');
  if (CHECK_ONLY) { say('Run Update-TruckPlayer.bat to install them.'); return 0; }

  // what needs to be closed first
  const touchApp = todo.some((f) => f.path === 'westplay.exe' || f.path.startsWith('ui/'));
  const touchKeys = todo.some((f) => f.path === 'truckplayer-keys.exe');
  const touchRadio = todo.some((f) => f.path.startsWith('radio/'));

  let appWasRunning = false, keysWasRunning = false;
  if (!NO_RESTART) {
    if (touchApp && isRunning('westplay.exe')) {
      appWasRunning = true;
      say('Closing TruckPlayer to apply the update...');
      killImage('westplay.exe');
      await sleep(1200);
    }
    if (touchKeys && isRunning('truckplayer-keys.exe')) {
      keysWasRunning = true;
      killImage('truckplayer-keys.exe');
      await sleep(500);
    }
  }

  // 1) download everything to .new files first (nothing is touched if a download fails)
  try { fs.rmSync(path.join(RADIO_DIR, 'update-backup'), { recursive: true, force: true }); } catch {}
  const staged = [];
  let done = 0;
  for (const f of todo) {
    const url = base + '/files/' + encodeURIComponent(manifest.version) + '/' + f.path.split('/').map(encodeURIComponent).join('/');
    const tmp = abs(f.path) + '.new';
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    let ok = false, why = '';
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      try {
        const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(300000) });
        if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
        const st = fs.statSync(tmp);
        if (st.size !== f.size) throw new Error('size mismatch (' + st.size + ' vs ' + f.size + ')');
        const h = await sha256File(tmp);
        if (h !== f.sha256) throw new Error('checksum mismatch');
        ok = true;
      } catch (e) { why = (e && e.message) || String(e); try { fs.unlinkSync(tmp); } catch {} await sleep(800); }
    }
    if (!ok) {
      for (const s of staged) { try { fs.unlinkSync(s.tmp); } catch {} }
      throw new Error('download failed for ' + f.path + ' (' + why + ')');
    }
    staged.push({ f, tmp });
    done++;
    say('  downloaded ' + done + '/' + todo.length + ': ' + f.path);
  }

  // 2) swap them in
  const failed = [];
  for (const s of staged) {
    if (!backupAndReplace(s.tmp, s.f)) {
      failed.push(s.f.path + ' (' + lastReplaceError + ')');
      try { fs.unlinkSync(s.tmp); } catch {}
    }
  }

  // 3) bring things back
  if (!NO_RESTART) {
    if (touchRadio || failed.length === 0) { await restartRadio(); }
    if (keysWasRunning) {
      const keys = path.join(ROOT, 'truckplayer-keys.exe');
      if (fs.existsSync(keys)) spawnDetached(keys, { cwd: ROOT });
    }
    if (appWasRunning) {
      const exe = path.join(ROOT, 'westplay.exe');
      if (fs.existsSync(exe)) spawnDetached(exe, { cwd: ROOT });
    }
  }

  if (failed.length) {
    say('');
    say('Updated most files, but these were in use and could not be replaced:');
    for (const x of failed) say('  ' + x);
    say('Close TruckPlayer (and anything using those files) and run Update-TruckPlayer.bat again.');
    return 2;
  }
  say('');
  say('Updated to ' + manifest.version + ' (' + staged.length + ' file(s)).');
  if (!NO_RESTART) {
    if (appWasRunning) say('TruckPlayer was restarted.');
    say('Radio helper restarted. You are on the latest version.');
  }
  return 0;
}

main().then((code) => process.exit(code || 0)).catch((e) => {
  say('');
  say('Update failed: ' + ((e && e.message) || e));
  process.exit(1);
});
