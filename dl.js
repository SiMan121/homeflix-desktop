'use strict';
/*
 * HomeFlix downloads for offline use. A phone asks for a movie, episode, home video or song; if the file is
 * already something an iPhone plays it is handed over as it is, otherwise it is converted first (one at a time)
 * into a cached mp4 / m4a. No outside packages.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DAY = 86400000;
const KEEP_MS = 7 * DAY;
const QUALITIES = { orig: 1080, 720: 720, 480: 480 }; // "orig" = original picture size, but never above 1080p
const AUDIO_RAW_IOS = new Set(['.mp3', '.m4a', '.aac', '.alac', '.wav', '.aiff', '.aif', '.flac']);
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.alac': 'audio/mp4', '.wav': 'audio/wav',
  '.aiff': 'audio/aiff', '.aif': 'audio/aiff', '.flac': 'audio/flac',
};

module.exports = function createDl(ctx) {
  const { CACHE, sendJSON, serveFile, FFMPEG_BIN, hasFFmpeg, ffInfo, iosDirectOk, resolveItem } = ctx;
  const DIR = path.join(CACHE, 'dl');
  fs.mkdirSync(DIR, { recursive: true });

  /* ---- housekeeping: forget old conversions, and any half-written files from an earlier run ---- */
  function cleanup() {
    let names = [];
    try { names = fs.readdirSync(DIR); } catch { return; }
    for (const n of names) {
      const f = path.join(DIR, n);
      try {
        if (n.endsWith('.part') ? !running || path.basename(running.part) !== n : Date.now() - fs.statSync(f).mtimeMs > KEEP_MS) fs.rmSync(f, { force: true });
      } catch { /* ignore */ }
    }
  }
  let running = null;
  cleanup();
  setInterval(cleanup, 6 * 3600000).unref();

  /* ---- jobs: one conversion at a time, the rest wait in line ---- */
  const jobs = new Map(); // key -> { key, state: queued|running|ready|error, progress, error, file, part, proc, ... }
  const queue = [];

  function kill() { if (running && running.proc) { try { running.proc.kill('SIGKILL'); } catch { /* gone */ } } }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { kill(); process.exit(0); });
  process.on('exit', kill);

  function next() {
    if (running || !queue.length) return;
    const job = queue.shift();
    running = job;
    job.state = 'running';
    const fail = (msg) => {
      job.state = 'error';
      job.error = msg;
      try { fs.rmSync(job.part, { force: true }); } catch { /* ignore */ }
      running = null;
      next();
    };
    let proc;
    try {
      proc = spawn(FFMPEG_BIN, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats',
        '-i', job.src, ...job.args, '-f', job.format, job.part,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { return fail(String(e.message)); }
    job.proc = proc;
    let buf = '', err = '';
    proc.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)$/.exec(l); // both are microseconds in practice
        if (m && job.duration > 0) job.progress = Math.max(job.progress, Math.min(0.99, Number(m[1]) / 1e6 / job.duration));
      }
    });
    proc.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    proc.on('error', (e) => fail(String(e.message)));
    proc.on('close', (code) => {
      if (job.state !== 'running') return;
      if (code !== 0) return fail(err.trim().split('\n').pop() || 'The converter stopped (code ' + code + ')');
      try {
        fs.renameSync(job.part, job.out);
        job.size = fs.statSync(job.out).size;
      } catch (e) { return fail(String(e.message)); }
      job.state = 'ready';
      job.progress = 1;
      job.proc = null;
      running = null;
      next();
    });
  }

  /* ---- what would we hand over for this item? ---- */
  function plan(id, q) {
    const item = resolveItem(id);
    if (!item) return null;
    const file = item.file;
    const ext = path.extname(file).toLowerCase();
    const base = path.basename(file, ext);
    const key = `${id}-${q}`;
    const out = { id, key, src: file, q, kind: item.kind };
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (item.kind === 'music') {
      if (AUDIO_RAW_IOS.has(ext) || !hasFFmpeg) return { ...out, raw: true, filename: path.basename(file), mime: MIME[ext] || 'application/octet-stream', size: st.size };
      return { ...out, raw: false, filename: base + '.m4a', mime: 'audio/mp4', format: 'ipod', ext: '.m4a', duration: ffInfo(file).duration,
        args: ['-map', '0:a:0', '-vn', '-sn', '-dn', '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'] };
    }
    const info = hasFFmpeg ? ffInfo(file) : { duration: 0, video: null, audio: [] };
    const maxH = QUALITIES[q];
    // An already phone-friendly file is handed over untouched, unless a smaller size was asked for and this one is bigger.
    const tooBig = q !== 'orig' && info.video && info.video.h > maxH;
    if (!hasFFmpeg || info.duration <= 0 || (iosDirectOk(file, info) && !tooBig)) {
      return { ...out, raw: true, filename: path.basename(file), mime: MIME[ext] || 'video/mp4', size: st.size };
    }
    return { ...out, raw: false, filename: base + '.mp4', mime: 'video/mp4', format: 'mp4', ext: '.mp4', duration: info.duration,
      args: [
        '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
        '-vf', `scale=-2:'min(ih,${maxH})',format=yuv420p`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', q === '480' ? '25' : '22', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-ac', '2', '-b:a', '160k', '-movflags', '+faststart',
      ] };
  }

  const outFile = (pl) => path.join(DIR, pl.key + pl.ext);
  const cleanName = (n) => n.replace(/[\u0000-\u001f"\\/]/g, '_');

  function view(pl) {
    const base = { filename: pl.filename, mime: pl.mime };
    if (pl.raw) return { state: 'ready', progress: 1, size: pl.size, ...base, converted: false };
    const out = outFile(pl);
    const job = jobs.get(pl.key);
    if (job && (job.state === 'queued' || job.state === 'running')) return { state: 'preparing', progress: job.progress, size: 0, ...base, converted: true };
    if (job && job.state === 'error') return { state: 'error', progress: 0, size: 0, ...base, converted: true, error: job.error };
    try { const st = fs.statSync(out); return { state: 'ready', progress: 1, size: st.size, ...base, converted: true }; } catch { /* not made yet */ }
    return { state: 'preparing', progress: 0, size: 0, ...base, converted: true, needsPrepare: true }; // nothing started yet: POST prepare
  }

  function prepare(pl) {
    if (pl.raw) return;
    const out = outFile(pl);
    const old = jobs.get(pl.key);
    if (old && (old.state === 'queued' || old.state === 'running')) return;
    try { if (fs.statSync(out).size > 0) { fs.utimesSync(out, new Date(), new Date()); return; } } catch { /* convert it */ }
    const job = { key: pl.key, state: 'queued', progress: 0, error: '', src: pl.src, out, part: out + '.part', args: pl.args, format: pl.format, duration: pl.duration, proc: null, size: 0 };
    jobs.set(pl.key, job);
    queue.push(job);
    next();
  }

  /* ---- routing: /api/dl/<id>/info|prepare|file ---- */
  async function handle(req, res, u, p, hf) {
    const m = /^\/api\/dl\/([a-f0-9]{12})\/(info|prepare|file)$/.exec(p);
    if (!m) return false;
    if (hf && hf.perms && hf.perms.download === false) return sendJSON(res, { error: 'Your account does not have access to this' }, 403), true;
    const [, id, what] = m;
    const method = what === 'prepare' ? 'POST' : 'GET';
    if (req.method !== method && !(method === 'GET' && req.method === 'HEAD')) return sendJSON(res, { error: 'Bad request' }, 405), true;
    const q = u.searchParams.get('q') || 'orig';
    if (!Object.prototype.hasOwnProperty.call(QUALITIES, q)) return sendJSON(res, { error: 'q must be orig, 720 or 480' }, 400), true;
    const pl = plan(id, q);
    if (!pl) return sendJSON(res, { error: 'Not found' }, 404), true;
    if (what === 'prepare') prepare(pl);
    if (what !== 'file') return sendJSON(res, view(pl)), true;
    const v = view(pl);
    if (v.state !== 'ready') return sendJSON(res, { error: 'Not ready yet', ...v }, 409), true;
    const file = pl.raw ? pl.src : outFile(pl);
    const orig = res.writeHead;
    const fname = cleanName(pl.filename);
    res.writeHead = function (code, headers) { // serveFile builds the headers; add the download name on the way out
      if (headers && typeof headers === 'object') headers['Content-Disposition'] = `attachment; filename="${fname.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(pl.filename)}`;
      return orig.call(this, code, headers);
    };
    serveFile(req, res, file, pl.mime);
    return true;
  }

  return { handle };
};
