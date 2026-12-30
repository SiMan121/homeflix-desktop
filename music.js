'use strict';
// Windows' own hidden folders on a drive (a folder like "$uicideboy$" is a normal folder and must stay visible).
const WIN_SYSTEM_DIR = /^(\$recycle\.bin|\$winreagent|\$sysreset|\$getcurrent|\$windows\.~(bt|ws)|system volume information)$/i;
/*
 * HomeFlix Music: finds songs in your music folders, reads their tags (title, artist, album...), serves cover art,
 * streams the songs, and keeps playlists per person. No outside packages.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const createSongCache = require('./songcache');

const AUDIO = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.wma', '.aiff', '.aif', '.alac', '.ape', '.wv']);
const MIME = {
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wma': 'audio/x-ms-wma', '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff', '.alac': 'audio/mp4', '.ape': 'audio/x-ape', '.wv': 'audio/x-wavpack',
};
// What each kind of device cannot play by itself. Those songs are converted to AAC on the fly.
const NO_WEB = new Set(['.wma', '.aiff', '.aif', '.ape', '.wv', '.alac']);
const NO_IOS = new Set(['.ogg', '.oga', '.opus', '.wma', '.ape', '.wv']);
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'artwork'];
const COVER_EXT = ['.jpg', '.jpeg', '.png', '.webp'];

module.exports = function createMusic(ctx) {
  const { cfg, DATA, CACHE, sendJSON, readBody, serveFile, FFMPEG_BIN, hasFFmpeg } = ctx;
  const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
  const ART_DIR = path.join(CACHE, 'musicart');
  fs.mkdirSync(ART_DIR, { recursive: true });
  const TAGS_FILE = path.join(DATA, 'music-tags.json');
  const PL_FILE = path.join(DATA, 'playlists.json');

  let tagCache = {};
  try { tagCache = JSON.parse(fs.readFileSync(TAGS_FILE, 'utf8')); } catch { /* first run */ }
  let playlists = {};
  try { playlists = JSON.parse(fs.readFileSync(PL_FILE, 'utf8')); } catch { /* first run */ }
  let plTimer = null;
  const savePlaylists = () => { clearTimeout(plTimer); plTimer = setTimeout(() => { try { fs.writeFileSync(PL_FILE, JSON.stringify(playlists)); } catch { /* ignore */ } }, 500); };

  /* ---- online covers and artist photos (Deezer's free public database; no account needed) ----
     Only filled in when BOTH the artist and the album name are recognised exactly. Your own albums, anything with a cover
     already (inside the songs or cover.jpg), and anything you switch off are never touched. */
  const ART_FILE = path.join(DATA, 'music-art.json');
  let artDB = { skipAlbums: {}, skipArtists: {}, online: {}, tried: {} };
  try { artDB = Object.assign(artDB, JSON.parse(fs.readFileSync(ART_FILE, 'utf8'))); } catch { /* first run */ }
  let artSaveT = null;
  const saveArtDB = () => { clearTimeout(artSaveT); artSaveT = setTimeout(() => { try { fs.writeFileSync(ART_FILE, JSON.stringify(artDB)); } catch { /* ignore */ } }, 500); };
  let artVersion = Date.now();
  const norm2 = (x) => String(x || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s[-\u2013]\s.*(remaster|deluxe|edition|version|anniversary|expanded|bonus).*$/i, '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^the /, '');
  const albumKey = (a) => 'a:' + norm2(a.artist) + '|' + norm2(a.title);
  const artistKey = (name) => 'r:' + norm2(name);
  const artistId = (name) => hash('r:' + norm2(name));
  const artistPhotoFile = (id) => path.join(ART_DIR, 'artist-' + id + '.jpg');
  const ARTIST_LOCAL = ['artist.jpg', 'artist.jpeg', 'artist.png', 'artist.webp'];

  const songs = createSongCache();

  let LIB = { tracks: [], albums: [], artists: [], files: new Map(), byId: new Map(), albumById: new Map(), artistById: new Map() };
  const status = { scanning: false, done: 0, total: 0, warnings: [], art: { running: false, done: 0, total: 0 } };
  let scanAgain = false;

  /* ---- reading tags with ffmpeg (once per file; remembered in music-tags.json) ---- */
  function readTags(file) {
    return new Promise((resolve) => {
      if (!hasFFmpeg) return resolve({});
      let err = '';
      let p;
      try { p = spawn(FFMPEG_BIN, ['-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); } catch { return resolve({}); }
      const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, 20000);
      p.stderr.on('data', (d) => { if (err.length < 200000) err += d; });
      const done = () => { clearTimeout(timer); resolve(parseTags(err)); };
      p.on('error', done);
      p.on('close', done);
    });
  }
  function parseTags(text) {
    const out = { tag: {}, duration: 0, art: false };
    const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (d) out.duration = +d[1] * 3600 + +d[2] * 60 + parseFloat(d[3]);
    out.art = /Video:.*\(attached pic\)/.test(text);
    // Tags usually sit at the top; Ogg/Opus files keep them inside the first sound stream instead.
    const top = {}, strm = {};
    let sec = '';
    let seenAudio = false;
    for (const line of text.split(/\r?\n/)) {
      if (/^Input #/.test(line)) { sec = 'top'; continue; }
      const st = /^\s*Stream #\d+:\d+.*?:\s*(\w+):/.exec(line);
      if (st) { sec = st[1] === 'Audio' && !seenAudio ? 'audio' : 'other'; if (sec === 'audio') seenAudio = true; continue; }
      if (/^\s*Duration:/.test(line)) { sec = 'dur'; continue; }
      if (/^\s*Metadata:/.test(line)) continue;
      if (sec !== 'top' && sec !== 'audio') continue;
      const m = /^\s{2,}([A-Za-z_ ]+?)\s*:\s?(.*)$/.exec(line);
      if (m) (sec === 'top' ? top : strm)[m[1].trim().toLowerCase().replace(/\s+/g, '_')] = m[2].trim();
    }
    out.tag = { ...strm, ...top };
    return out;
  }

  function walk(dir, out) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name.startsWith('@') || WIN_SYSTEM_DIR.test(e.name) || e.name === '_HomeFlix Deleted') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (AUDIO.has(path.extname(e.name).toLowerCase())) out.push(p);
    }
  }

  const num = (s) => { const m = /\d+/.exec(String(s || '')); return m ? +m[0] : 0; };
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  async function scan() {
    if (status.scanning) { scanAgain = true; return; }
    status.scanning = true;
    status.warnings = [];
    try {
      const entries = []; // { file, root }
      for (const root of cfg.musicFolders || []) {
        const R = path.resolve(root);
        if (!fs.existsSync(R)) { status.warnings.push(`Music folder not found: ${root}`); continue; }
        const list = [];
        walk(R, list);
        for (const file of list) entries.push({ file, root: R });
      }
      status.total = entries.length;
      status.done = 0;

      // read tags for new or changed files, a few at a time
      const need = [];
      const have = new Map();
      for (const en of entries) {
        let st;
        try { st = fs.statSync(en.file); } catch { continue; }
        const c = tagCache[en.file];
        if (c && c.m === st.mtimeMs && c.s === st.size) { have.set(en.file, { st, c }); status.done++; }
        else need.push({ ...en, st });
      }
      let idx = 0, sinceSave = 0;
      const worker = async () => {
        while (idx < need.length) {
          const en = need[idx++];
          const r = await readTags(en.file);
          const c = { m: en.st.mtimeMs, s: en.st.size, tag: r.tag || {}, duration: r.duration || 0, art: !!r.art };
          tagCache[en.file] = c;
          have.set(en.file, { st: en.st, c });
          status.done++;
          if (++sinceSave >= 200) { sinceSave = 0; try { fs.writeFileSync(TAGS_FILE, JSON.stringify(tagCache)); } catch { /* ignore */ } }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      // forget files that no longer exist
      const live = new Set(entries.map((e) => e.file));
      for (const f of Object.keys(tagCache)) if (!live.has(f)) delete tagCache[f];
      try { fs.writeFileSync(TAGS_FILE, JSON.stringify(tagCache)); } catch { /* ignore */ }

      build(entries, have);
    } catch (e) {
      status.warnings.push('Music scan failed: ' + e.message);
    }
    status.scanning = false;
    if (scanAgain) { scanAgain = false; scan(); }
  }

  function build(entries, have) {
    const tracks = [];
    const files = new Map();
    const albumsMap = new Map();
    for (const { file, root } of entries) {
      const h = have.get(file);
      if (!h) continue;
      const { st, c } = h;
      const t = c.tag || {};
      const rel = path.relative(root, path.dirname(file)).split(path.sep).filter(Boolean);
      const base = path.basename(file, path.extname(file));
      // No tags? Guess from the folders: Music/Artist/Album/01 Song.mp3
      const folderAlbum = rel.length ? rel[rel.length - 1] : '';
      const folderArtist = rel.length >= 2 ? rel[rel.length - 2] : (rel.length === 1 ? '' : '');
      const title = t.title || base.replace(/^\s*\d{1,3}\s*[-._)]\s*/, '').trim() || base;
      const artist = t.artist || t.album_artist || t.albumartist || folderArtist || 'Unknown Artist';
      const album = t.album || folderAlbum || 'Unknown Album';
      const albumArtistTag = t.album_artist || t.albumartist || '';
      const id = hash('m:' + file);
      const dir = path.dirname(file);
      const track = {
        id, title, artist, album, albumArtist: albumArtistTag, track: num(t.track), disc: num(t.disc) || 1,
        year: num(t.date || t.year) || null, genre: t.genre || '', duration: Math.round(c.duration || 0),
        ext: path.extname(file).toLowerCase().slice(1), size: st.size, added: st.mtimeMs,
      };
      const gkey = norm(album) + '|' + (albumArtistTag ? norm(albumArtistTag) : norm(dir));
      track.albumId = hash('a:' + gkey);
      files.set(id, { file, art: c.art });
      tracks.push(track);
      let a = albumsMap.get(track.albumId);
      if (!a) { a = { id: track.albumId, title: album, albumArtist: albumArtistTag, tracks: [], dir, year: null, added: 0 }; albumsMap.set(a.id, a); }
      a.tracks.push(track);
      a.added = Math.max(a.added, st.mtimeMs);
    }
    const albums = [];
    for (const a of albumsMap.values()) {
      a.tracks.sort((x, y) => x.disc - y.disc || x.track - y.track || x.title.localeCompare(y.title));
      const artists = new Set(a.tracks.map((x) => norm(x.artist)));
      const artist = a.albumArtist || (artists.size === 1 ? a.tracks[0].artist : 'Various Artists');
      const years = a.tracks.map((x) => x.year).filter(Boolean);
      albums.push({
        id: a.id, title: a.title, artist, year: years.length ? Math.min(...years) : null, added: a.added,
        trackIds: a.tracks.map((x) => x.id), duration: a.tracks.reduce((n, x) => n + x.duration, 0),
      });
    }
    albums.sort((x, y) => x.artist.localeCompare(y.artist) || (x.year || 0) - (y.year || 0) || x.title.localeCompare(y.title));
    const byId = new Map(tracks.map((x) => [x.id, x]));
    const albumById = new Map(albums.map((x) => [x.id, x]));
    const artistMap = new Map();
    for (const a of albums) {
      const id = artistId(a.artist);
      if (!artistMap.has(id)) artistMap.set(id, { id, name: a.artist, dirs: new Set() });
      artistMap.get(id).dirs.add(path.dirname(path.dirname((files.get(a.trackIds[0]) || { file: '' }).file)));
    }
    const artists = [...artistMap.values()];
    const artistById = new Map(artists.map((x) => [x.id, x]));
    LIB = { tracks, albums, artists, files, byId, albumById, artistById, version: Date.now() };
    songs.clear(); // files may have changed
    decorate();
    lookupArt().catch(() => {});
  }

  const hasFile = (f) => { try { return fs.statSync(f).size > 0; } catch { return false; } };
  function artistLocalFile(ar) {
    for (const d of ar.dirs) for (const n of ARTIST_LOCAL) { const f = path.join(d, n); if (hasFile(f)) return f; }
    return null;
  }
  function localSource(a) {
    const first = LIB.files.get(a.trackIds[0]);
    if (!first) return false;
    return !!(first.art || folderCover(path.dirname(first.file)));
  }
  // what the apps need to know about each album / artist's picture
  function decorate() {
    for (const a of LIB.albums) {
      if (artDB.online[a.id] && localSource(a)) { // you added your own cover later: yours wins
        try { fs.unlinkSync(path.join(ART_DIR, a.id + '.jpg')); } catch { /* gone */ }
        delete artDB.online[a.id];
      }
      a.art = artDB.online[a.id] ? 'online' : '';
      a.skipArt = !!artDB.skipAlbums[albumKey(a)];
    }
    for (const ar of LIB.artists) {
      ar.skipArt = !!artDB.skipArtists[artistKey(ar.name)];
      ar.localFile = artistLocalFile(ar); // looked up once here: asking again on every request would wake (and wait for) sleeping drives
      ar.photo = !!ar.localFile || hasFile(artistPhotoFile(ar.id));
    }
  }

  /* ---- cover art: a picture inside the song file, or cover.jpg / folder.jpg next to it ---- */
  function folderCover(dir) {
    let names;
    try { names = fs.readdirSync(dir); } catch { return null; }
    for (const n of COVER_NAMES) for (const e of COVER_EXT) {
      const hit = names.find((x) => x.toLowerCase() === n + e);
      if (hit) return path.join(dir, hit);
    }
    return null;
  }
  const artJobs = new Map();
  function artFor(albumId) {
    const dest = path.join(ART_DIR, albumId + '.jpg');
    if (fs.existsSync(dest)) return Promise.resolve(dest);
    if (fs.existsSync(dest + '.none')) return Promise.resolve(null);
    if (artJobs.has(albumId)) return artJobs.get(albumId);
    const a = LIB.albumById.get(albumId);
    if (!a) return Promise.resolve(null);
    const job = new Promise((resolve) => {
      const first = LIB.files.get(a.trackIds[0]);
      const finish = (v) => { artJobs.delete(albumId); if (!v) { try { fs.writeFileSync(dest + '.none', ''); } catch { /* ignore */ } } resolve(v); };
      if (!first) return finish(null);
      const side = folderCover(path.dirname(first.file));
      const src = side || (first.art ? first.file : null);
      if (!src) return finish(null);
      if (!hasFFmpeg) return finish(side);
      const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-an', '-frames:v', '1', '-vf', "scale='min(600,iw)':-2", '-q:v', '3', dest];
      let p;
      try { p = spawn(FFMPEG_BIN, args, { stdio: 'ignore', windowsHide: true }); } catch { return finish(side); }
      p.on('error', () => finish(side));
      p.on('close', () => finish(fs.existsSync(dest) ? dest : side));
    });
    artJobs.set(albumId, job);
    return job;
  }

  function artistPhotoFor(id) {
    const ar = LIB.artistById.get(id);
    if (!ar) return null;
    return ar.localFile || (hasFile(artistPhotoFile(id)) ? artistPhotoFile(id) : null);
  }

  /* ---- the online lookup ---- */
  const DEEZER = process.env.HOMEFLIX_DEEZER || 'https://api.deezer.com';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function getJSON(url) {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'HomeFlix' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  async function download(url, dest) {
    if (!url || /\/images\/(artist|cover)\/\//.test(url)) return false; // Deezer's "no picture" placeholder
    const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'HomeFlix' } });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) return false;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 2000) return false;
    fs.writeFileSync(dest, buf);
    return true;
  }
  async function findOnline(a) {
    const want = { al: norm2(a.title), ar: norm2(a.artist) };
    const queries = [`artist:"${a.artist}" album:"${a.title}"`, `${a.artist} ${a.title}`];
    for (const q of queries) {
      const j = await getJSON(DEEZER + '/search/album?limit=15&q=' + encodeURIComponent(q));
      const hit = (j.data || []).find((r) => r && r.artist && norm2(r.title) === want.al && norm2(r.artist.name) === want.ar);
      if (hit) return hit;
      await sleep(300);
    }
    return null;
  }
  let artRunning = false, artAgain = false;
  async function lookupArt() {
    if (cfg.musicLookup === false || !hasFFmpegOrNot()) return;
    if (artRunning) { artAgain = true; return; }
    artRunning = true;
    let changed = false;
    try {
      const queue = [];
      const now = Date.now();
      for (const a of LIB.albums) {
        if (/^(various artists|unknown artist)$/i.test(a.artist) || /^unknown album$/i.test(a.title)) continue;
        const ar = LIB.artistById.get(artistId(a.artist));
        const needCover = !localSource(a) && !artDB.skipAlbums[albumKey(a)] && !artDB.online[a.id];
        const needPhoto = !!ar && !artDB.skipArtists[artistKey(a.artist)] && !ar.photo;
        if (!needCover && !needPhoto) continue;
        const t = artDB.tried[albumKey(a)];
        if (t && now - t < 30 * 86400000) continue; // looked recently and nothing matched; try again next month
        queue.push({ a, ar, needCover, needPhoto });
      }
      status.art = { running: true, done: 0, total: queue.length };
      for (const job of queue) {
        const { a, ar } = job;
        // an earlier album may already have found this artist's photo
        job.needPhoto = job.needPhoto && !!ar && !hasFile(artistPhotoFile(ar.id));
        if (!job.needCover && !job.needPhoto) { status.art.done++; continue; }
        try {
          const hit = await findOnline(a);
          let applied = false;
          if (hit) {
            if (job.needCover && !artDB.skipAlbums[albumKey(a)]) {
              const dest = path.join(ART_DIR, a.id + '.jpg');
              if (await download(hit.cover_xl || hit.cover_big, dest)) { artDB.online[a.id] = 1; try { fs.unlinkSync(dest + '.none'); } catch { /* none */ } changed = true; applied = true; }
            }
            if (job.needPhoto && ar && !artDB.skipArtists[artistKey(ar.name)] && hit.artist) {
              if (await download(hit.artist.picture_xl || hit.artist.picture_big, artistPhotoFile(ar.id))) { changed = true; applied = true; }
            }
          }
          if (!applied) artDB.tried[albumKey(a)] = Date.now();
        } catch (e) {
          if (/fetch failed|timeout|abort|ENOTFOUND|ECONN|EAI_AGAIN/i.test(String(e && (e.message + (e.cause ? e.cause.code : ''))))) break; // offline: try again at the next scan
        }
        status.art.done++;
        saveArtDB();
        await sleep(350);
      }
    } finally {
      status.art.running = false;
      artRunning = false;
      if (changed) { artVersion = Date.now(); decorate(); }
      saveArtDB();
      if (artAgain) { artAgain = false; lookupArt().catch(() => {}); }
    }
  }
  const hasFFmpegOrNot = () => true;

  /* turn automatic pictures off or on for one album or artist (and ask again) */
  function artAction(kind, id, action) {
    if (kind === 'album') {
      const a = LIB.albumById.get(id);
      if (!a) return false;
      const k = albumKey(a);
      const dest = path.join(ART_DIR, a.id + '.jpg');
      const dropOnline = () => { if (artDB.online[a.id]) { try { fs.unlinkSync(dest); } catch { /* gone */ } delete artDB.online[a.id]; } try { fs.unlinkSync(dest + '.none'); } catch { /* none */ } };
      if (action === 'skip') { artDB.skipAlbums[k] = 1; dropOnline(); }
      else if (action === 'unskip') { delete artDB.skipAlbums[k]; delete artDB.tried[k]; }
      else if (action === 'retry') { delete artDB.tried[k]; delete artDB.skipAlbums[k]; dropOnline(); }
    } else {
      const ar = LIB.artistById.get(id);
      if (!ar) return false;
      const k = artistKey(ar.name);
      if (action === 'skip') { artDB.skipArtists[k] = 1; try { fs.unlinkSync(artistPhotoFile(id)); } catch { /* none */ } }
      else { delete artDB.skipArtists[k]; for (const a of LIB.albums) if (artistId(a.artist) === id) delete artDB.tried[albumKey(a)]; if (action === 'retry') { try { fs.unlinkSync(artistPhotoFile(id)); } catch { /* none */ } } }
    }
    saveArtDB();
    artVersion = Date.now();
    decorate();
    if (action !== 'skip') lookupArt().catch(() => {});
    return true;
  }

  /* ---- streaming: the song itself, or an AAC copy for formats the device cannot play ---- */
  function transcode(req, res, file) {
    if (!hasFFmpeg) { res.writeHead(415); return res.end('This song needs ffmpeg'); }
    res.writeHead(200, { 'Content-Type': 'audio/aac', 'Cache-Control': 'no-cache' });
    const p = spawn(FFMPEG_BIN, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-vn', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k', '-f', 'adts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    p.stdout.pipe(res);
    const stop = () => { try { p.kill('SIGKILL'); } catch { /* gone */ } };
    res.on('close', stop);
    p.on('error', () => res.end());
  }

  /* ---- the song file: from memory when it was read ahead, otherwise from the drive. Never blocks the whole server while a
     sleeping drive wakes up. ---- */
  async function sendSong(req, res, file, type) {
    let gone = false;
    res.on('close', () => { gone = true; });
    const buf = await songs.get(file);
    let size;
    if (buf) size = buf.length;
    else { try { size = (await fs.promises.stat(file)).size; } catch { if (!gone) { res.writeHead(404); res.end('File missing'); } return; } }
    if (gone) return;
    let start = 0, end = size - 1, code = 200;
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m && (m[1] !== '' || m[2] !== '')) {
      if (m[1] === '') start = Math.max(0, size - parseInt(m[2], 10));
      else { start = parseInt(m[1], 10); if (m[2]) end = Math.min(parseInt(m[2], 10), size - 1); }
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      code = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(code, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();
    if (buf) return res.end(buf.subarray(start, end + 1));
    const stream = fs.createReadStream(file, { start, end });
    stream.pipe(res);
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy());
  }

  /* ---- playlists (each person has their own) ---- */
  const plOf = (user) => (playlists[user] = playlists[user] || []);
  const plView = (p) => ({ id: p.id, name: p.name, trackIds: p.trackIds, updated: p.updated });

  /** Returns true when the request was for music and has been answered. */
  async function handle(req, res, u, p, hf) {
    let m;
    const noMusic = hf && hf.perms && hf.perms.music === false && !hf.admin;
    if (noMusic) { // this account may not use music: nothing to show, nothing to change
      if (p === '/api/music' && req.method === 'GET') {
        return sendJSON(res, { scanning: false, done: 0, total: 0, version: 0, warnings: [], folders: [], admin: false, hasMusic: false, artVersion, artLookup: { running: false, done: 0, total: 0 }, lookupOn: false, artists: [], tracks: [], albums: [] }), true;
      }
      if (p === '/api/playlists' && req.method === 'GET') return sendJSON(res, { playlists: [] }), true;
      if (p === '/api/playlists' || p === '/api/music/art' || p === '/api/music/ready' || /^\/audio\//.test(p)) return sendJSON(res, { error: 'Your account does not have access to this' }, 403), true;
    }
    if (p === '/api/music' && req.method === 'GET') {
      const slim = u.searchParams.get('meta') === '1';
      return sendJSON(res, {
        scanning: status.scanning, done: status.done, total: status.total, version: LIB.version || 0,
        warnings: hf.local ? status.warnings : [], folders: hf.local ? (cfg.musicFolders || []) : [],
        admin: !!hf.admin, hasMusic: (cfg.musicFolders || []).length > 0, artVersion, artLookup: status.art, lookupOn: cfg.musicLookup !== false,
        artists: slim ? [] : LIB.artists.map((x) => ({ id: x.id, name: x.name, photo: x.photo, local: !!x.localFile, skipArt: x.skipArt })),
        tracks: slim ? [] : LIB.tracks, albums: slim ? [] : LIB.albums,
      }), true;
    }
    if ((m = p.match(/^\/audio\/([a-f0-9]{12})$/))) {
      const f = LIB.files.get(m[1]);
      if (!f) { res.writeHead(404); res.end('Not found'); return true; }
      const ext = path.extname(f.file).toLowerCase();
      const ios = u.searchParams.get('client') === 'ios';
      if ((ios ? NO_IOS : NO_WEB).has(ext)) { transcode(req, res, f.file); return true; }
      await sendSong(req, res, f.file, MIME[ext] || 'audio/mpeg');
      return true;
    }
    if ((m = p.match(/^\/img\/([a-f0-9]{12})\/art$/))) {
      const dest = LIB.albumById.has(m[1]) ? await artFor(m[1]) : artistPhotoFor(m[1]);
      if (!dest) { res.writeHead(404, { 'Cache-Control': 'no-cache' }); res.end(); return true; }
      serveFile(req, res, dest, 'image/jpeg');
      return true;
    }
    // "These songs are coming up": read them into memory now, while the current one plays.
    if (p === '/api/music/ready' && req.method === 'POST') {
      let b;
      try { b = JSON.parse(await readBody(req, 5000)); } catch { b = null; }
      const files = [].concat((b && b.ids) || []).slice(0, 3).map((id) => LIB.files.get(String(id))).filter(Boolean).map((f) => f.file);
      songs.want(files);
      return sendJSON(res, { ok: true }), true;
    }
    if (p === '/api/music/art' && req.method === 'POST') {
      if (!hf.admin) return sendJSON(res, { error: 'Only an administrator can do that' }, 403), true;
      let b;
      try { b = JSON.parse(await readBody(req, 2000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400), true; }
      if (!['album', 'artist'].includes(b.kind) || !['skip', 'unskip', 'retry'].includes(b.action) || !artAction(b.kind, String(b.id), b.action)) return sendJSON(res, { error: 'Bad request' }, 400), true;
      return sendJSON(res, { ok: true, artVersion }), true;
    }
    if (p === '/api/playlists' && req.method === 'GET') {
      return sendJSON(res, { playlists: plOf(hf.user).map(plView) }), true;
    }
    if (p === '/api/playlists' && req.method === 'POST') {
      let b;
      try { b = JSON.parse(await readBody(req, 200000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400), true; }
      const list = plOf(hf.user);
      const find = (id) => list.find((x) => x.id === id);
      const ids = (a) => [].concat(a || []).filter((x) => LIB.byId.has(x));
      const name = String(b.name || '').trim().slice(0, 80);
      if (b.action === 'create') {
        if (!name) return sendJSON(res, { error: 'Give the playlist a name' }, 400), true;
        const pl = { id: crypto.randomBytes(6).toString('hex'), name, trackIds: ids(b.trackIds), updated: Date.now() };
        list.push(pl);
        savePlaylists();
        return sendJSON(res, { ok: true, playlist: plView(pl), playlists: list.map(plView) }), true;
      }
      const pl = find(b.id);
      if (!pl) return sendJSON(res, { error: 'No such playlist' }, 404), true;
      if (b.action === 'rename' && name) pl.name = name;
      else if (b.action === 'delete') playlists[hf.user] = list.filter((x) => x !== pl);
      else if (b.action === 'add') pl.trackIds.push(...ids(b.trackIds).filter((x) => !pl.trackIds.includes(x)));
      else if (b.action === 'remove') pl.trackIds = pl.trackIds.filter((x) => ![].concat(b.trackIds || []).includes(x));
      else if (b.action === 'set') pl.trackIds = ids(b.trackIds);
      else return sendJSON(res, { error: 'Bad request' }, 400), true;
      pl.updated = Date.now();
      savePlaylists();
      return sendJSON(res, { ok: true, playlists: plOf(hf.user).map(plView) }), true;
    }
    return false;
  }

  const forgetUser = (name) => { for (const k of Object.keys(playlists)) if (k.toLowerCase() === String(name).toLowerCase()) delete playlists[k]; savePlaylists(); };
  const owns = (id) => LIB.byId.has(id) || LIB.albumById.has(id) || LIB.artistById.has(id);
  return { albums: () => LIB.albums, forgetUser, owns, scan, handle, status, fileOf: (id) => { const f = LIB.files.get(id); return f ? f.file : null; }, tracks: () => LIB.tracks.length, lookup: () => lookupArt().catch(() => {}) };
};
