'use strict';
// Windows' own hidden folders on a drive (a folder like "$uicideboy$" is a normal folder and must stay visible).
const WIN_SYSTEM_DIR = /^(\$recycle\.bin|\$winreagent|\$sysreset|\$getcurrent|\$windows\.~(bt|ws)|system volume information)$/i;
/*
 * HomeFlix File manager (administrators only): browse, make folders, rename, move, delete (to a trash folder) and
 * upload files inside the configured library folders. Nothing outside those folders can ever be touched.
 * No outside packages.
 */
const fs = require('fs');
const path = require('path');

const TRASH = '.homeflix-trash';
const EXT = new Set([
  // video
  '.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.wmv', '.flv', '.mpg', '.mpeg', '.ts', '.m2ts',
  // audio
  '.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.wma', '.aiff', '.aif', '.alac', '.ape', '.wv',
  // images
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.heic',
  // subtitles
  '.srt', '.vtt', '.ass', '.ssa', '.sub',
]);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const IS_WIN = process.platform === 'win32';

class FmError extends Error {
  constructor(msg, code = 400) { super(msg); this.code = code; }
}

/** One path segment (a file or folder name): no separators, control or Windows-reserved characters, no dot-names. */
function checkName(n) {
  if (typeof n !== 'string' || !n || n.length > 255) throw new FmError('Bad name');
  if (/[\u0000-\u001f\u007f<>:"/\\|?*]/.test(n)) throw new FmError('A name cannot contain / \\ : * ? " < > | or control characters');
  if (n === '.' || n === '..' || n.startsWith('.')) throw new FmError('A name cannot start with a dot');
  if (/[. ]$/.test(n) || /^ /.test(n)) throw new FmError('A name cannot start with a space or end with a dot or space');
  if (RESERVED.test(n)) throw new FmError('That name is reserved by Windows');
  return n;
}

/** A relative folder path from the app ("" = the root itself, "a/b" otherwise) -> array of safe segments. */
function checkRel(rel) {
  if (rel == null || rel === '') return [];
  if (typeof rel !== 'string' || rel.length > 4000) throw new FmError('Bad path');
  if (/[\u0000-\u001f\u007f\\]/.test(rel)) throw new FmError('Bad path');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) throw new FmError('Bad path');
  const segs = rel.split('/').filter((s) => s !== '');
  for (const s of segs) checkName(s);
  return segs;
}

module.exports = function createFm(ctx) {
  const { cfg, sendJSON, readBody, rescan, save, dataDir } = ctx;
  const key = (s) => (IS_WIN ? s.toLowerCase() : s);

  /* ---- roots: r0..rN by order (movie, tv, video, photo, music), the same folder listed twice counts once ---- */
  function roots() {
    const out = [];
    const seen = new Set();
    const add = (list, kind) => {
      for (const f of [].concat(list || [])) {
        if (!f) continue;
        const abs = path.resolve(String(f));
        if (seen.has(key(abs))) continue;
        seen.add(key(abs));
        out.push({ id: 'r' + out.length, label: path.basename(abs) || abs, kind, path: abs });
      }
    };
    add(cfg.movieFolders, 'movie');
    add(cfg.tvFolders, 'tv');
    add(cfg.videoFolders, 'video');
    add(cfg.photoFolders, 'photo');
    add(cfg.musicFolders, 'music');
    return out;
  }
  function rootOf(id) {
    const r = roots().find((x) => x.id === id);
    if (!r) throw new FmError('No such folder', 404);
    let real;
    try { real = fs.realpathSync(r.path); } catch { throw new FmError('That folder is not available', 404); }
    return { ...r, real };
  }
  const inside = (root, p) => key(p) === key(root.real) || key(p).startsWith(key(root.real + path.sep));

  /**
   * Resolve segments inside a root. The parent folder (after following symlinks) must be inside the root; the entry
   * itself too, unless noFollow (rename/delete/move act on a symlink itself, never on what it points to).
   */
  function resolveIn(root, segs, { noFollow = false } = {}) {
    // Walk the path one piece at a time and only look closer at real links (symlinks / junctions). Asking the OS for the
    // "real path" of every folder is not reliable on Windows (OneDrive folders, drive letter case, short names), and made
    // normal sub-folders look like they were outside the library.
    let cur = root.real;
    for (let i = 0; i < segs.length; i++) {
      const last = i === segs.length - 1;
      const next = path.join(cur, segs[i]);
      const st = lstat(next);
      if (!st) {
        if (last) return next; // does not exist (yet): fine for the callers that create or check it
        throw new FmError('Not found', 404);
      }
      if (st.isSymbolicLink() && !(last && noFollow)) {
        let target;
        try { target = fs.realpathSync(next); } catch { throw new FmError('Not found', 404); }
        if (!inside(root, target)) throw new FmError('That link leads outside your library folder', 403);
        if (last) return next;
        cur = target;
      } else {
        cur = next;
      }
    }
    return cur;
  }
  const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const extOk = (n) => EXT.has(path.extname(n).toLowerCase());
  const freeOf = (p) => { try { const s = fs.statfsSync(p); return Number(s.bavail) * Number(s.bsize); } catch { return null; } };

  /* ---- debounced rescan after any change ---- */
  let rescanTimer = null;
  const changed = () => { clearTimeout(rescanTimer); rescanTimer = setTimeout(() => { try { rescan(); } catch (e) { console.warn('rescan failed: ' + e.message); } }, 3000); rescanTimer.unref(); };

  /* ---- operations ---- */
  function list(q) {
    const root = rootOf(q.get('root'));
    const segs = checkRel(q.get('path'));
    const dir = resolveIn(root, segs);
    if (!isDir(dir)) throw new FmError('Not a folder', 404);
    const entries = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || WIN_SYSTEM_DIR.test(e.name)) continue; // hides the trash, dotfiles and Windows system folders
      let st;
      try { st = fs.statSync(path.join(dir, e.name)); } catch { continue; } // broken link
      const isD = st.isDirectory();
      if (!isD && !st.isFile()) continue;
      entries.push({ name: e.name, dir: isD, size: isD ? 0 : st.size, mtime: Math.floor(st.mtimeMs) });
    }
    entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) : a.dir ? -1 : 1));
    let trash = false;
    if (!segs.length) { try { trash = fs.readdirSync(path.join(root.real, TRASH)).length > 0; } catch { /* none */ } }
    return { root: root.id, path: segs.join('/'), parent: segs.length ? segs.slice(0, -1).join('/') : null, entries, free: freeOf(dir), ...(trash ? { trash: true } : {}) };
  }

  function moveEntry(src, dst) {
    try { fs.renameSync(src, dst); } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.cpSync(src, dst, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true }); // other disk: copy, then remove
      fs.rmSync(src, { recursive: true, force: true });
    }
  }

  function op(b) {
    const root = rootOf(b.root);
    const segs = checkRel(b.path);
    switch (b.action) {
      case 'mkdir': {
        const dir = resolveIn(root, segs);
        if (!isDir(dir)) throw new FmError('Not a folder', 404);
        const t = path.join(dir, checkName(b.name));
        if (lstat(t)) throw new FmError('Already exists', 409);
        fs.mkdirSync(t);
        return;
      }
      case 'rename': {
        if (!segs.length) throw new FmError('Cannot rename the library folder itself');
        const src = resolveIn(root, segs, { noFollow: true });
        const st = lstat(src);
        if (!st) throw new FmError('Not found', 404);
        const name = checkName(b.name);
        if (!st.isDirectory() && !extOk(name)) throw new FmError('That file type is not allowed');
        const dst = path.join(path.dirname(src), name);
        if (lstat(dst) && key(dst) !== key(src)) throw new FmError('Already exists', 409);
        fs.renameSync(src, dst);
        return;
      }
      case 'move': {
        if (!segs.length) throw new FmError('Cannot move the library folder itself');
        const src = resolveIn(root, segs, { noFollow: true });
        const st = lstat(src);
        if (!st) throw new FmError('Not found', 404);
        const toRoot = b.toRoot ? rootOf(b.toRoot) : root;
        const dstDir = resolveIn(toRoot, checkRel(b.toPath));
        if (!isDir(dstDir)) throw new FmError('Destination is not a folder', 404);
        const dst = path.join(dstDir, segs[segs.length - 1]);
        if (lstat(dst)) throw new FmError('Already exists there', 409);
        if (st.isDirectory() && (key(dstDir) === key(src) || key(dstDir).startsWith(key(src + path.sep)))) throw new FmError('Cannot move a folder into itself');
        moveEntry(src, dst);
        return;
      }
      case 'delete': {
        if (!segs.length) throw new FmError('Cannot delete the library folder itself');
        const src = resolveIn(root, segs, { noFollow: true });
        if (!lstat(src)) throw new FmError('Not found', 404);
        const trash = path.join(root.real, TRASH);
        fs.mkdirSync(trash, { recursive: true });
        let dst = path.join(trash, `${Date.now()}-${segs[segs.length - 1]}`);
        for (let i = 1; lstat(dst); i++) dst = path.join(trash, `${Date.now()}-${i}-${segs[segs.length - 1]}`);
        moveEntry(src, dst);
        return;
      }
      case 'emptytrash': {
        const trash = path.join(root.real, TRASH);
        const st = lstat(trash);
        if (st && st.isDirectory()) for (const n of fs.readdirSync(trash)) fs.rmSync(path.join(trash, n), { recursive: true, force: true });
        return;
      }
      default: throw new FmError('Bad request');
    }
  }

  /* ---- upload: the request body is streamed straight into "<name>.part", then renamed ---- */
  const activeParts = new Set();
  function upload(req, res, q) {
    let root, dir, name, target, part;
    const len = /^\d+$/.test(req.headers['content-length'] || '') ? Number(req.headers['content-length']) : -1;
    const fail = (e) => {
      const code = e instanceof FmError ? e.code : 500;
      const msg = e instanceof FmError ? e.message : 'Could not save the file';
      if (!(e instanceof FmError)) console.warn('upload failed: ' + e.message);
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify({ error: msg }), () => { try { req.destroy(); } catch { /* gone */ } }); // do not read the rest of a refused upload
    };
    try {
      if (len < 0) throw new FmError('Content-Length is required', 411);
      root = rootOf(q.get('root'));
      dir = resolveIn(root, checkRel(q.get('path')));
      if (!isDir(dir)) throw new FmError('Not a folder', 404);
      name = checkName(q.get('name'));
      if (!extOk(name)) throw new FmError('That file type is not allowed');
      target = path.join(dir, name);
      part = target + '.part';
      const over = req.headers['x-overwrite'] === '1';
      const ex = lstat(target);
      if (ex && !over) throw new FmError('A file with that name already exists', 409);
      if (ex && !ex.isFile()) throw new FmError('Cannot replace a folder', 409);
      if (activeParts.has(key(part))) throw new FmError('That file is already being uploaded', 409);
      const free = freeOf(dir);
      if (free != null && len > free) throw new FmError('Not enough free space on the disk', 507);
    } catch (e) { return fail(e); }

    activeParts.add(key(part));
    const ws = fs.createWriteStream(part, { flags: 'w' });
    let done = false;
    const cleanup = () => { activeParts.delete(key(part)); try { fs.unlinkSync(part); } catch { /* already gone */ } };
    const abort = (e) => {
      if (done) return;
      done = true;
      req.unpipe(ws);
      ws.destroy();
      ws.once('close', cleanup);
      if (!res.writableEnded && !res.destroyed) fail(e instanceof FmError ? e : new Error(e && e.message ? e.message : 'upload aborted'));
    };
    req.on('aborted', () => abort(new Error('client aborted')));
    req.on('error', abort);
    res.on('close', () => { if (!done && !res.writableEnded) abort(new Error('connection closed')); });
    ws.on('error', abort);
    ws.on('finish', () => {
      if (done) return;
      done = true;
      try {
        const size = fs.statSync(part).size;
        if (size !== len) throw new FmError('Upload was cut short');
        const ex = lstat(target);
        if (ex && req.headers['x-overwrite'] !== '1') throw new FmError('A file with that name already exists', 409);
        fs.renameSync(part, target);
        activeParts.delete(key(part));
        changed();
        sendJSON(res, { ok: true, size });
      } catch (e) { cleanup(); fail(e); }
    });
    req.pipe(ws);
  }


  /* ---- library folders: choose which folders on this computer HomeFlix scans (administrators, also from the phone) ---- */
  const LIB_CATS = { movies: 'movieFolders', tv: 'tvFolders', videos: 'videoFolders', music: 'musicFolders' };
  const BLOCKED = IS_WIN
    ? [process.env.SystemRoot || 'C:\\Windows', process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', process.env.ProgramData || 'C:\\ProgramData']
    : ['/proc', '/sys', '/dev', '/etc', '/bin', '/sbin', '/usr', '/boot', '/var/lib', '/run'];
  const within = (child, parent) => { const c = key(path.resolve(child)), p = key(path.resolve(parent)); return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep); };
  const isFsRoot = (a) => path.parse(a).root === a;
  const dirOnly = (d, full) => d.isDirectory() || (d.isSymbolicLink() && (() => { try { return fs.statSync(full).isDirectory(); } catch { return false; } })());

  function libFolders() {
    const out = {};
    for (const [cat, k] of Object.entries(LIB_CATS)) out[cat] = [].concat(cfg[k] || []);
    return out;
  }
  function browse(sp) {
    const raw = String(sp.get('path') || '');
    const shortcuts = [];
    const home = require('os').homedir();
    for (const n of ['Videos', 'Movies', 'Music', 'Pictures', 'Downloads', 'Documents', 'Desktop']) {
      const f = path.join(home, n);
      try { if (fs.statSync(f).isDirectory()) shortcuts.push({ name: n, path: f }); } catch { /* not there */ }
    }
    if (!raw) { // the top: drives on Windows, "/" elsewhere
      const dirs = [];
      if (IS_WIN) for (const L of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { const d = L + ':\\'; try { if (fs.existsSync(d)) dirs.push({ name: L + ':', path: d }); } catch { /* skip */ } }
      else dirs.push({ name: '/', path: '/' });
      return { path: '', parent: null, dirs, shortcuts, sep: path.sep };
    }
    if (raw.includes('\u0000') || !path.isAbsolute(raw)) throw new FmError('Bad folder');
    const abs = path.resolve(raw);
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { throw new FmError(e.code === 'ENOENT' ? 'That folder is gone' : 'Cannot open that folder (' + (e.code || 'error') + ')', e.code === 'ENOENT' ? 404 : 403); }
    const dirs = ents.filter((d) => !d.name.startsWith('.') && !WIN_SYSTEM_DIR.test(d.name) && dirOnly(d, path.join(abs, d.name)))
      .map((d) => ({ name: d.name, path: path.join(abs, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })).slice(0, 3000);
    const par = path.dirname(abs);
    return { path: abs, parent: par === abs ? '' : par, dirs, shortcuts, sep: path.sep };
  }
  function libEdit(b) {
    const k = LIB_CATS[String(b.category || '')];
    if (!k) throw new FmError('Choose movies, tv, videos or music');
    const cur = [].concat(cfg[k] || []);
    if (typeof b.add === 'string') {
      const raw = b.add.trim();
      if (!raw || raw.includes('\u0000') || !path.isAbsolute(raw)) throw new FmError('Bad folder');
      const abs = path.resolve(raw);
      let st; try { st = fs.statSync(abs); } catch { throw new FmError('That folder does not exist', 404); }
      if (!st.isDirectory()) throw new FmError('That is not a folder');
      if (isFsRoot(abs)) throw new FmError('Pick a folder inside the drive, not the whole drive');
      if (BLOCKED.some((x) => within(abs, x))) throw new FmError('That is a system folder');
      if (dataDir && within(abs, dataDir)) throw new FmError('That is HomeFlix\'s own settings folder');
      if (cur.some((x) => key(path.resolve(x)) === key(abs))) throw new FmError('That folder is already in the list');
      cfg[k] = cur.concat(abs);
    } else if (typeof b.remove === 'string') {
      const t = key(path.resolve(b.remove));
      const next = cur.filter((x) => key(path.resolve(x)) !== t);
      if (next.length === cur.length) throw new FmError('That folder is not in the list', 404);
      cfg[k] = next;
    } else throw new FmError('Bad request');
    save();
    rescan();
  }

  /* ---- routing ---- */
  async function handle(req, res, u, p, hf) {
    if (!p.startsWith('/api/fm/')) return false;
    if (!hf || !hf.admin) return sendJSON(res, { error: 'Only an administrator can do that' }, 403), true;
    try {
      if (p === '/api/fm/roots' && req.method === 'GET') {
        return sendJSON(res, { roots: roots().map(({ id, label, kind, path: pa }) => ({ id, label, kind, path: pa })) }), true;
      }
      if (p === '/api/fm/libfolders' && req.method === 'GET') return sendJSON(res, { folders: libFolders() }), true;
      if (p === '/api/fm/browse' && req.method === 'GET') return sendJSON(res, browse(u.searchParams)), true;
      if (p === '/api/fm/libfolders' && req.method === 'POST') {
        let b;
        try { b = JSON.parse(await readBody(req, 20000)); } catch { throw new FmError('Bad request'); }
        if (!b || typeof b !== 'object') throw new FmError('Bad request');
        libEdit(b);
        return sendJSON(res, { ok: true, folders: libFolders() }), true;
      }
      if (p === '/api/fm/list' && req.method === 'GET') return sendJSON(res, list(u.searchParams)), true;
      if (p === '/api/fm/op' && req.method === 'POST') {
        let b;
        try { b = JSON.parse(await readBody(req, 20000)); } catch { throw new FmError('Bad request'); }
        if (!b || typeof b !== 'object') throw new FmError('Bad request');
        op(b);
        changed();
        return sendJSON(res, { ok: true }), true;
      }
      if (p === '/api/fm/upload' && req.method === 'PUT') { upload(req, res, u.searchParams); return true; }
      return sendJSON(res, { error: 'Not found' }, 404), true;
    } catch (e) {
      if (e instanceof FmError) return sendJSON(res, { error: e.message }, e.code), true;
      console.warn('file manager: ' + e.message);
      return sendJSON(res, { error: 'That did not work: ' + (e.code || e.message) }, 500), true;
    }
  }

  return { handle, roots };
};
