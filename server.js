'use strict';
// Windows' own hidden folders on a drive (a folder like "$uicideboy$" is a normal folder and must stay visible).
const WIN_SYSTEM_DIR = /^(\$recycle\.bin|\$winreagent|\$sysreset|\$getcurrent|\$windows\.~(bt|ws)|system volume information)$/i;
/*
 * HomeFlix - a tiny, dependency-free media server for your own movie and TV files.
 * Run:  node server.js     (needs Node.js 18 or newer)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const zlib = require('zlib');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
// Where settings and the cover cache live. The desktop app points this at its own user-data folder.
const DATA = process.env.HOMEFLIX_DATA || ROOT;
const CACHE = path.join(DATA, 'cache');
const IMG = path.join(CACHE, 'images');
const META_FILE = path.join(CACHE, 'metadata.json');
const MATCH_FILE = path.join(DATA, 'matches.json'); // titles you pinned to a specific TMDB entry; kept even if the cache is cleared
const CONFIG_FILE = process.env.HOMEFLIX_CONFIG || path.join(DATA, 'config.json');
fs.mkdirSync(IMG, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

/* ------------------------------------------------------------------ config */
const DEFAULTS = {
  appName: 'HomeFlix',
  host: '127.0.0.1', // HomeFlix only listens on this computer
  port: 3000,
  openBrowser: true,
  movieFolders: [],
  tvFolders: [],
  videoFolders: [], // home videos: never looked up online
  musicFolders: [], // songs
  theme: { preset: 'blackred', bg: '#000000', panel: '#111111', accent: '#e50914', text: '#f4f4f7' }, // colours, shared with the phone
  musicLookup: true, // fill in missing album covers and artist photos from Deezer's public database
  tmdbApiKey: '',
  remote: false, // true = phones and other computers may log in (needs at least one account)
};

// ---- colours (set on the computer, used by the browser and the phone app) ----
const HEX = /^#[0-9a-f]{6}$/i;
const THEME_DEFAULT = { preset: 'blackred', bg: '#000000', panel: '#111111', accent: '#e50914', text: '#f4f4f7' };
function cleanTheme(t) {
  t = t && typeof t === 'object' ? t : {};
  const o = { ...THEME_DEFAULT };
  for (const k of ['bg', 'panel', 'accent', 'text']) if (typeof t[k] === 'string' && HEX.test(t[k])) o[k] = t[k].toLowerCase();
  o.preset = typeof t.preset === 'string' ? t.preset.replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || 'custom' : 'custom';
  return o;
}
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgbHex = (a) => '#' + a.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mixHex = (a, b, t) => { const x = hexRgb(a), y = hexRgb(b); return rgbHex(x.map((v, i) => v + (y[i] - v) * t)); };
function themeFull() {
  const t = cleanTheme(cfg.theme);
  return { ...t, panel2: mixHex(t.panel, '#ffffff', 0.07), accent2: mixHex(t.accent, '#ffffff', 0.2), muted: mixHex(t.text, t.bg, 0.45) };
}
function themeCss() {
  const t = themeFull();
  return `:root{--bg:${t.bg};--panel:${t.panel};--panel2:${t.panel2};--text:${t.text};--muted:${t.muted};--accent:${t.accent};--accent2:${t.accent2}}\n`;
}

function loadConfig() {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULTS, null, 2));
    } else {
      console.error('\nCould not read config.json: ' + e.message);
      console.error('Tip: in config.json use forward slashes in paths, e.g. "D:/Movies" (not D:\\Movies).\n');
      process.exit(1);
    }
  }
  const c = { ...DEFAULTS, ...user };
  c.movieFolders = [].concat(c.movieFolders || []).filter(Boolean);
  c.tvFolders = [].concat(c.tvFolders || []).filter(Boolean);
  c.videoFolders = [].concat(c.videoFolders || []).filter(Boolean);
  c.musicFolders = [].concat(c.musicFolders || []).filter(Boolean);
  c.musicLookup = c.musicLookup !== false;
  c.theme = cleanTheme(c.theme);
  c.remote = !!c.remote;
  return c;
}
const cfg = loadConfig();
// What is written back to config.json when you change settings (so env overrides below never get saved).
const saved = { appName: cfg.appName, host: '127.0.0.1', port: cfg.port, openBrowser: cfg.openBrowser };
const saveConfig = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify({
  ...saved, movieFolders: cfg.movieFolders, tvFolders: cfg.tvFolders, videoFolders: cfg.videoFolders, musicFolders: cfg.musicFolders, musicLookup: cfg.musicLookup !== false, tmdbApiKey: cfg.tmdbApiKey, remote: !!cfg.remote, theme: cfg.theme,
}, null, 2));
if (process.env.HOMEFLIX_PORT != null) cfg.port = Number(process.env.HOMEFLIX_PORT);
if (process.env.HOMEFLIX_NO_OPEN) cfg.openBrowser = false;

/* ------------------------------------------------------------------ who is asking */
// Remote access off: only this computer can connect (the server listens on 127.0.0.1 only).
// Remote access on: everyone, including the window on this computer, must be logged in, except the app's own
// window, which proves itself with a secret key that only the desktop app knows.
const auth = require('./auth')(DATA, process.env.HOMEFLIX_LOCAL_KEY || '');

/* ------------------------------------------------------------------ helpers */
const VIDEO = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.wmv', '.flv', '.mpg', '.mpeg', '.ts', '.m2ts']);
const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm',
  '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.wmv': 'video/x-ms-wmv',
  '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg', '.ts': 'video/mp2t',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.avif': 'image/avif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.m3u8': 'application/vnd.apple.mpegurl',
};
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const PHOTO = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif']); // photos inside home-video folders

const QUALITY = /\b(480p|576p|720p|1080p|1440p|2160p|4k|uhd|hdr|blu[ -]?ray|bdrip|brrip|webrip|web[ -]?dl|hdtv|dvdrip|dvdscr|x264|x265|h[ .]?26[45]|hevc|xvid|divx|aac|ac3|dts|remux|proper|repack|extended|unrated|imax|yify|yts|rarbg)\b/i;
const clean = (s) => s.replace(/\[[^\]]*\]/g, ' ').replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
const trimEnds = (s) => s.replace(/^[\s\-–(\[]+/, '').replace(/[\s\-–(\[]+$/, '').trim();

/** "The.Matrix.1999.1080p.BluRay" -> { title: "The Matrix", year: 1999 } */
function parseTitle(raw) {
  const s = clean(raw);
  let year = null;
  let cut = -1;
  const re = /\b((?:19|20)\d{2})\b/g;
  let m;
  while ((m = re.exec(s))) {
    if (m.index > 0) { year = +m[1]; cut = m.index; }
  }
  let title;
  if (cut > 0) title = s.slice(0, cut);
  else {
    const q = s.search(QUALITY);
    title = q > 0 ? s.slice(0, q) : s;
  }
  title = trimEnds(title);
  return { title: title || s || raw, year };
}

function parseSE(name) {
  let m = name.match(/[sS](\d{1,2})[ ._-]?[eE](\d{1,3})(?:[-eE]\d{1,3})*/);
  if (!m) m = name.match(/\b(\d{1,2})x(\d{2,3})\b/);
  if (!m) return null;
  return { season: +m[1], episode: +m[2], prefix: name.slice(0, m.index), rest: name.slice(m.index + m[0].length) };
}

const isSeasonDir = (n) => /^(season|series|s)[\s._-]*\d+$/i.test(n) || /^specials?$/i.test(n);
function seasonFromDir(n) {
  if (/^specials?$/i.test(n)) return 0;
  const m = n.match(/(\d+)$/);
  return m ? +m[1] : null;
}

function walk(dir, out = [], exts = VIDEO) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.name.startsWith('.') || e.name.startsWith('@') || WIN_SYSTEM_DIR.test(e.name) || e.name === '_HomeFlix Deleted') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, exts);
    else if (exts.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

function countVideos(dir) {
  try { return fs.readdirSync(dir).filter((f) => VIDEO.has(path.extname(f).toLowerCase())).length; } catch { return 0; }
}

function firstExisting(dir, names) {
  for (const n of names) {
    const p = path.join(dir, n);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const withExts = (bases) => bases.flatMap((b) => IMAGE_EXT.map((e) => b + e));

function findSub(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  return firstExisting(dir, [base + '.srt', base + '.en.srt', base + '.eng.srt', base + '.vtt']);
}

/* ------------------------------------------------------------------ library */
let LIB = { movies: [], shows: [], videos: [], videoIds: new Set(), photos: [], photoIds: new Set(), files: new Map(), subs: new Map(), art: new Map(), warnings: [] };

function scan() {
  const movies = [];
  const videos = [];
  const photos = [];
  const photoIds = new Set();
  const videoIds = new Set();
  const showMap = new Map();
  const files = new Map();
  const subs = new Map();
  const art = new Map();
  const warnings = [];

  const skip = (file, st) => /\bsample\b/i.test(path.basename(file)) && st.size < 100 * 1024 * 1024;

  // A home-video folder that sits inside a movie or TV folder: those files belong to Videos only.
  const norm = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  const videoRoots = cfg.videoFolders.map((r) => norm(path.resolve(r)));
  const inVideos = (f) => { const x = norm(f); return videoRoots.some((r) => x === r || x.startsWith(r + path.sep)); };

  for (const root of cfg.movieFolders) {
    const R = path.resolve(root);
    if (!fs.existsSync(R)) { warnings.push(`Movie folder not found: ${root}`); continue; }
    for (const file of walk(R)) {
      if (inVideos(file)) continue;
      const st = fs.statSync(file);
      if (skip(file, st)) continue;
      const dir = path.dirname(file);
      const base = path.basename(file, path.extname(file));
      let { title, year } = parseTitle(base);
      if (!year && dir !== R) {
        const p = parseTitle(path.basename(dir));
        if (p.year) { title = p.title; year = p.year; }
      }
      const id = hash('m:' + file);
      files.set(id, file);
      const sub = findSub(file);
      if (sub) subs.set(id, sub);
      let poster = firstExisting(dir, withExts([base, base + '-poster']));
      if (!poster && dir !== R && countVideos(dir) === 1) {
        poster = firstExisting(dir, withExts(['poster', 'folder', 'cover', 'movie']));
      }
      if (poster) art.set(id, poster);
      movies.push({ id, type: 'movie', title, year, size: st.size, added: st.mtimeMs });
    }
  }

  for (const root of cfg.tvFolders) {
    const R = path.resolve(root);
    if (!fs.existsSync(R)) { warnings.push(`TV folder not found: ${root}`); continue; }
    for (const file of walk(R)) {
      if (inVideos(file)) continue;
      const st = fs.statSync(file);
      if (skip(file, st)) continue;
      const rel = path.relative(R, file).split(path.sep);
      const fname = path.basename(file, path.extname(file));
      const se = parseSE(fname);

      let showName, showYear = null, showFolder = null;
      if (rel.length > 1 && !isSeasonDir(rel[0])) {
        const p = parseTitle(rel[0]);
        showName = p.title; showYear = p.year; showFolder = path.join(R, rel[0]);
      } else if (se && trimEnds(clean(se.prefix))) {
        const p = parseTitle(trimEnds(clean(se.prefix)));
        showName = p.title; showYear = p.year;
      } else {
        showName = path.basename(R);
      }

      let season = se ? se.season : null;
      if (season == null) {
        for (const part of rel.slice(0, -1)) if (isSeasonDir(part)) season = seasonFromDir(part);
      }
      if (season == null) season = 1;

      let epTitle = '';
      if (se) {
        let rest = clean(se.rest);
        const q = rest.search(QUALITY);
        if (q >= 0) rest = rest.slice(0, q);
        epTitle = trimEnds(rest);
      }

      const key = showName.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!showMap.has(key)) {
        showMap.set(key, { id: hash('s:' + key), type: 'tv', title: showName, year: showYear, episodes: [], added: 0, folder: showFolder });
      }
      const show = showMap.get(key);
      if (!show.year && showYear) show.year = showYear;
      if (!show.folder && showFolder) show.folder = showFolder;
      show.added = Math.max(show.added, st.mtimeMs);

      const id = hash('e:' + file);
      files.set(id, file);
      const sub = findSub(file);
      if (sub) subs.set(id, sub);
      show.episodes.push({ id, season, episode: se ? se.episode : null, title: epTitle, file, size: st.size });
    }
  }

  // Home videos: the file name is the title. Nothing is looked up online, so they never get matched to movies.
  for (const root of cfg.videoFolders) {
    const R = path.resolve(root);
    if (!fs.existsSync(R)) { warnings.push(`Video folder not found: ${root}`); continue; }
    for (const file of walk(R)) {
      const st = fs.statSync(file);
      const dir = path.dirname(file);
      const base = path.basename(file, path.extname(file));
      const id = hash('v:' + file);
      files.set(id, file);
      videoIds.add(id);
      const sub = findSub(file);
      if (sub) subs.set(id, sub);
      const own = firstExisting(dir, withExts([base, base + '-poster']));
      if (own) art.set(id, own);
      const rel = path.relative(R, dir);
      videos.push({ id, type: 'video', title: clean(base) || base, dir: rel ? rel.split(path.sep) : [], size: st.size, added: st.mtimeMs });
    }
    // Photos that sit next to the videos (often in a "Photos" folder): listed apart from the videos.
    for (const file of walk(R, [], PHOTO)) {
      let st;
      try { st = fs.statSync(file); } catch { continue; }
      const id = hash('p:' + file);
      files.set(id, file);
      photoIds.add(id);
      const rel = path.relative(R, path.dirname(file));
      photos.push({ id, type: 'photo', title: path.basename(file, path.extname(file)), dir: rel ? rel.split(path.sep) : [], size: st.size, added: st.mtimeMs });
    }
  }

  const shows = [...showMap.values()];
  for (const s of shows) {
    const bySeason = new Map();
    for (const e of s.episodes) {
      if (!bySeason.has(e.season)) bySeason.set(e.season, []);
      bySeason.get(e.season).push(e);
    }
    for (const list of bySeason.values()) {
      let max = Math.max(0, ...list.filter((e) => e.episode != null).map((e) => e.episode));
      list.filter((e) => e.episode == null)
        .sort((a, b) => a.file.localeCompare(b.file, undefined, { numeric: true }))
        .forEach((e) => { e.episode = ++max; });
    }
    s.episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
    if (s.folder) {
      const p = firstExisting(s.folder, withExts(['poster', 'folder', 'cover', 'show']));
      if (p) art.set(s.id, p);
    }
  }

  // id -> permission category, used to refuse direct access by id (see gateById)
  const cat = new Map();
  for (const m of movies) cat.set(m.id, 'movies');
  for (const s of shows) { cat.set(s.id, 'tv'); for (const e of s.episodes) cat.set(e.id, 'tv'); }
  for (const v of videos) cat.set(v.id, 'videos');
  for (const ph of photos) cat.set(ph.id, 'photos');
  LIB = { movies, shows, videos, videoIds, photos, photoIds, files, subs, art, warnings, cat, scannedAt: Date.now() };
  console.log(`Scanned: ${movies.length} movies, ${shows.length} shows (${shows.reduce((n, s) => n + s.episodes.length, 0)} episodes), ${videos.length} videos, ${photos.length} photos`);
  warnings.forEach((w) => console.warn('  ! ' + w));
  relinkPins([...movies, ...shows]);
  probeOrientations();
}

/* ------------------------------------------------------------------ metadata (TMDB) */
let META = {};
try { META = JSON.parse(fs.readFileSync(META_FILE, 'utf8')); } catch { /* first run */ }
const saveMeta = () => { try { fs.writeFileSync(META_FILE, JSON.stringify(META)); } catch (e) { console.warn('Could not save metadata cache:', e.message); } };

const status = { enriching: false, done: 0, total: 0, message: '' };

async function tmdb(p, params = {}, retry = true) {
  const u = new URL((process.env.HOMEFLIX_TMDB || 'https://api.themoviedb.org/3') + p);
  const headers = {};
  const key = cfg.tmdbApiKey.trim();
  if (key.length > 40) headers.Authorization = 'Bearer ' + key; // v4 read-access token
  else u.searchParams.set('api_key', key); // v3 key
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  const r = await fetch(u, { headers });
  if (r.status === 401) { const e = new Error('TMDB rejected your API key (check it in Settings)'); e.fatal = true; throw e; }
  if (r.status === 429 && retry) { await sleep(1500); return tmdb(p, params, false); }
  if (!r.ok) { const e = new Error('TMDB ' + r.status); e.status = r.status; throw e; }
  return r.json();
}

async function saveImage(tmdbPath, size, name) {
  if (!tmdbPath) return;
  const dest = path.join(IMG, name);
  if (fs.existsSync(dest)) return;
  const r = await fetch(`https://image.tmdb.org/t/p/${size}${tmdbPath}`);
  if (!r.ok) return;
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}

// "Fix match" choices are remembered three ways so they survive updates, reinstalls and moved files:
//  - by the movie's id (fast),
//  - by title + year (still works if the file is renamed, moved or the drive letter changes),
//  - in a second copy outside the app's folders (restored if the first one goes missing).
let MATCH = {};          // id -> TMDB id
let MATCH_NAMES = {};    // "movie|title|year" -> TMDB id
const MATCH_BACKUP = path.join(require('os').homedir(), 'HomeFlix backup', 'matches.json');
function readMatchFile(f) {
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (j && j.byId) return { byId: j.byId || {}, byName: j.byName || {} };
    return { byId: j || {}, byName: {} }; // older flat format
  } catch { return { byId: {}, byName: {} }; }
}
{
  const bak = readMatchFile(MATCH_BACKUP), cur = readMatchFile(MATCH_FILE);
  MATCH = Object.assign({}, bak.byId, cur.byId);
  MATCH_NAMES = Object.assign({}, bak.byName, cur.byName);
}
const saveMatch = () => {
  const body = JSON.stringify({ v: 2, byId: MATCH, byName: MATCH_NAMES }, null, 1);
  try { fs.writeFileSync(MATCH_FILE, body); } catch (e) { console.warn('Could not save matches:', e.message); }
  try { fs.mkdirSync(path.dirname(MATCH_BACKUP), { recursive: true }); fs.writeFileSync(MATCH_BACKUP, body); } catch { /* backup is best effort */ }
};
if (!Object.keys(readMatchFile(MATCH_FILE).byId).length && Object.keys(MATCH).length) saveMatch(); // restored from the backup copy
const nameKeys = (it) => {
  const t = String(it.title || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
  const k = `${it.type === 'tv' ? 'tv' : 'movie'}|${t}`;
  return it.year ? [`${k}|${it.year}`, k] : [k];
};
/** After every scan: re-attach saved choices to items whose id changed, and drop stale cached matches. */
function relinkPins(items) {
  let changed = false;
  for (const it of items) {
    if (!MATCH[it.id]) {
      const hit = nameKeys(it).map((k) => MATCH_NAMES[k]).find(Boolean);
      if (hit) { MATCH[it.id] = hit; changed = true; }
    }
    const want = MATCH[it.id];
    if (want && META[it.id] && META[it.id].tmdbId && META[it.id].tmdbId !== want) forgetMeta(it); // cached the wrong title: fetch the right one
  }
  if (changed) saveMatch();
}
function rememberPin(it, tmdbId) {
  for (const k of nameKeys(it)) { if (tmdbId == null) delete MATCH_NAMES[k]; else MATCH_NAMES[k] = tmdbId; }
}

const normTitle = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const yearOf = (r) => +String(r.release_date || r.first_air_date || '').slice(0, 4) || null;

/** Pick the best search result: exact title (and year) beats TMDB's "most popular" order, so "Beetlejuice" is not "Beetlejuice Beetlejuice". */
function pickResult(results, title, year) {
  if (!results?.length) return null;
  const want = normTitle(title);
  const score = (r) => {
    let n = 0;
    const names = [r.title, r.name, r.original_title, r.original_name].map(normTitle);
    if (names.includes(want)) n += 100;
    if (year) { const y = yearOf(r); if (y === year) n += 50; else if (y && Math.abs(y - year) === 1) n += 20; }
    return n;
  };
  let best = results[0], bestScore = score(best);
  for (const r of results.slice(1)) {
    const sc = score(r);
    if (sc > bestScore || (sc === bestScore && sc > 0 && (r.vote_count || 0) > (best.vote_count || 0))) { best = r; bestScore = sc; }
  }
  return best;
}

async function searchTmdb(kind, title, year) {
  const yearKey = kind === 'movie' ? 'year' : 'first_air_date_year';
  let res = await tmdb(`/search/${kind}`, { query: title, include_adult: 'false', [yearKey]: year });
  if (!res.results?.length && year) res = await tmdb(`/search/${kind}`, { query: title, include_adult: 'false' });
  return pickResult(res.results, title, year);
}

/** Search used by the "Fix match" dialog: a list of candidates for you to choose from. */
async function searchCandidates(kind, query, year) {
  const yearKey = kind === 'movie' ? 'year' : 'first_air_date_year';
  const res = await tmdb(`/search/${kind}`, { query, include_adult: 'false', [yearKey]: year || undefined });
  return (res.results || []).slice(0, 12).map((r) => ({
    tmdbId: r.id, title: r.title || r.name, year: yearOf(r), overview: (r.overview || '').slice(0, 220), poster: r.poster_path || null,
  }));
}

/** Throw away what we know about an item (and its downloaded art) so it is fetched again. */
function forgetMeta(it) {
  delete META[it.id];
  for (const f of [`${it.id}_poster.jpg`, `${it.id}_backdrop.jpg`]) { try { fs.unlinkSync(path.join(IMG, f)); } catch { /* not there */ } }
  if (it.episodes) for (const e of it.episodes) { try { fs.unlinkSync(path.join(IMG, `${e.id}_still.jpg`)); } catch { /* not there */ } }
}

const RETRY_MS = 6 * 3600 * 1000;

/** Seasons of a matched show that still need a TMDB lookup. */
function seasonsNeeded(it, meta) {
  const tried = meta.seasonTried || {};
  const eps = meta.episodes || {};
  return [...new Set(it.episodes.map((e) => e.season))].filter((n) => {
    if (!tried[n]) return true; // never looked up, e.g. a season added after the show was first matched
    const missing = it.episodes.some((e) => e.season === n && !eps[`${n}x${e.episode}`]);
    return missing && Date.now() - tried[n] > RETRY_MS; // TMDB may not list a brand-new episode yet
  });
}

function needsEnrich(it) {
  const x = META[it.id];
  if (!x) return true;
  if (!x.found) return Date.now() - (x.tried || 0) > 24 * 3600 * 1000; // try unmatched titles again once a day
  return it.type === 'tv' && seasonsNeeded(it, x).length > 0;
}

async function enrichOne(it, force = false) {
  const tried = Date.now();
  if (it.type === 'movie') {
    const hit = MATCH[it.id] ? { id: MATCH[it.id] } : await searchTmdb('movie', it.title, it.year);
    if (!hit) { META[it.id] = { found: false, tried }; return; }
    const d = await tmdb(`/movie/${hit.id}`);
    META[it.id] = {
      found: true, tmdbId: hit.id, overview: d.overview, tagline: d.tagline, rating: d.vote_average,
      genres: (d.genres || []).map((g) => g.name), runtime: d.runtime, released: d.release_date, tried,
    };
    await saveImage(d.poster_path, 'w500', `${it.id}_poster.jpg`);
    await saveImage(d.backdrop_path, 'w1280', `${it.id}_backdrop.jpg`);
  } else {
    let meta = META[it.id];
    if (!meta || !meta.found || force) {
      const hit = MATCH[it.id] ? { id: MATCH[it.id] } : await searchTmdb('tv', it.title, it.year);
      if (!hit) { META[it.id] = { found: false, tried }; return; }
      const d = await tmdb(`/tv/${hit.id}`);
      meta = {
        found: true, tmdbId: hit.id, overview: d.overview, tagline: d.tagline, rating: d.vote_average,
        genres: (d.genres || []).map((g) => g.name), runtime: (d.episode_run_time || [])[0] || null,
        released: d.first_air_date, episodes: {}, seasonTried: {}, tried,
      };
      await saveImage(d.poster_path, 'w500', `${it.id}_poster.jpg`);
      await saveImage(d.backdrop_path, 'w1280', `${it.id}_backdrop.jpg`);
    }
    // The show is already matched; only (re)look up seasons that have not been fetched yet,
    // so a season you add later gets its titles, descriptions and thumbnails too.
    meta.episodes = meta.episodes || {};
    meta.seasonTried = force ? {} : (meta.seasonTried || {});
    for (const n of seasonsNeeded(it, meta)) {
      let sd;
      try { sd = await tmdb(`/tv/${meta.tmdbId}/season/${n}`); }
      catch (e) {
        if (e.fatal) throw e;
        if (e.status === 404) meta.seasonTried[n] = Date.now(); // TMDB has no such season; do not keep asking
        continue; // any other hiccup (network, rate limit): try again on the next scan
      }
      for (const e of sd.episodes || []) {
        meta.episodes[`${n}x${e.episode_number}`] = { name: e.name, overview: e.overview, runtime: e.runtime || null, still: e.still_path || null };
      }
      meta.seasonTried[n] = Date.now();
    }
    META[it.id] = meta;
    for (const e of it.episodes) {
      const em = meta.episodes[`${e.season}x${e.episode}`];
      if (em?.still) await saveImage(em.still, 'w300', `${e.id}_still.jpg`);
    }
  }
}

let enrichRunning = false;
async function enrich(force = false) {
  if (!cfg.tmdbApiKey || enrichRunning) return;
  enrichRunning = true;
  const items = [...LIB.movies, ...LIB.shows].filter((it) => force || needsEnrich(it));
  Object.assign(status, { enriching: items.length > 0, done: 0, total: items.length, message: '' });
  for (const it of items) {
    try { await enrichOne(it, force); }
    catch (e) {
      console.warn(`  metadata failed for "${it.title}": ${e.message}`);
      if (e.fatal) { status.message = e.message; break; }
    }
    status.done++;
    if (status.done % 5 === 0) saveMeta();
  }
  saveMeta();
  status.enriching = false;
  enrichRunning = false;
}

/* ------------------------------------------------------------------ API payload */
const extOf = (file) => path.extname(file || '').slice(1).toLowerCase();

const can = (hf, cat) => auth.allowed(hf, cat); // the one permission helper: can(hf, 'movies'|'tv'|'music'|'videos'|'photos'|'download')
const NO_ACCESS = 'Your account does not have access to this';
const noAccess = (res) => sendJSON(res, { error: NO_ACCESS }, 403);
const catOfId = (id) => LIB.cat.get(id) || (music.owns(id) ? 'music' : null);

function publicLibrary(req) {
  const hf = req && req.hf;
  const imgOk = (f) => fs.existsSync(path.join(IMG, f));
  const metaOf = (id) => META[id] || {};

  const movies = !can(hf, 'movies') ? [] : LIB.movies.map((m) => {
    const x = metaOf(m.id);
    return {
      id: m.id, type: 'movie', title: m.title, year: (MATCH[m.id] && x.released ? +x.released.slice(0, 4) : m.year) || (x.released ? +x.released.slice(0, 4) : null),
      size: m.size, added: m.added, overview: x.overview || '', tagline: x.tagline || '',
      rating: x.rating ? +x.rating.toFixed(1) : null, genres: x.genres || [], runtime: x.runtime || null,
      poster: (LIB.art.has(m.id) && !MATCH[m.id]) || imgOk(m.id + '_poster.jpg'), backdrop: imgOk(m.id + '_backdrop.jpg'),
      subs: LIB.subs.has(m.id), ext: extOf(LIB.files.get(m.id)), pinned: !!MATCH[m.id],
    };
  });

  const shows = !can(hf, 'tv') ? [] : LIB.shows.map((s) => {
    const x = metaOf(s.id);
    const em = x.episodes || {};
    const seasons = new Map();
    for (const e of s.episodes) {
      const info = em[`${e.season}x${e.episode}`] || {};
      if (!seasons.has(e.season)) seasons.set(e.season, []);
      seasons.get(e.season).push({
        id: e.id, season: e.season, episode: e.episode, title: info.name || e.title || '',
        overview: info.overview || '', runtime: info.runtime || x.runtime || null,
        still: imgOk(e.id + '_still.jpg'), subs: LIB.subs.has(e.id), ext: extOf(e.file),
      });
    }
    return {
      id: s.id, type: 'tv', title: s.title, year: s.year || (x.released ? +x.released.slice(0, 4) : null),
      added: s.added, overview: x.overview || '', tagline: x.tagline || '',
      rating: x.rating ? +x.rating.toFixed(1) : null, genres: x.genres || [], runtime: x.runtime || null,
      poster: (LIB.art.has(s.id) && !MATCH[s.id]) || imgOk(s.id + '_poster.jpg'), backdrop: imgOk(s.id + '_backdrop.jpg'),
      seasons: [...seasons.entries()].sort((a, b) => a[0] - b[0]).map(([season, episodes]) => ({ season, episodes })),
      pinned: !!MATCH[s.id],
    };
  });

  const videos = !can(hf, 'videos') ? [] : LIB.videos.map((v) => ({
    id: v.id, type: 'video', title: v.title, dir: v.dir, size: v.size, added: v.added, // dir = folder path inside the video folder
    poster: true, // a picture taken from the video itself (see /img route)
    subs: LIB.subs.has(v.id), ext: extOf(LIB.files.get(v.id)), genres: [], overview: '',
    orient: ORIENT[v.id]?.o || null, // 'v' vertical, 'h' horizontal, null = not checked yet
  }));

  const photos = !can(hf, 'photos') ? [] : LIB.photos.map((p) => ({ id: p.id, type: 'photo', title: p.title, dir: p.dir, size: p.size, added: p.added, poster: true }));

  return {
    photos, orientPending, appName: cfg.appName, movies, shows, videos, ffmpeg: !!FFMPEG, hasTmdb: !!cfg.tmdbApiKey,
    local: !!(req && req.hf && req.hf.local), // false on a phone: hides the Settings button there
    user: req && req.hf ? req.hf.user : '', admin: !!(req && req.hf && req.hf.admin), remote: !!cfg.remote,
    folders: req && req.hf && req.hf.local
      ? { movies: cfg.movieFolders, tv: cfg.tvFolders, videos: cfg.videoFolders, music: cfg.musicFolders }
      : { movies: [], tv: [], videos: [], music: [] },
    hasMusic: can(hf, 'music') && (cfg.musicFolders || []).length > 0, musicTracks: can(hf, 'music') ? music.tracks() : 0,
    perms: hf && hf.perms ? hf.perms : auth.allPerms(),
    warnings: req && req.hf && req.hf.local ? LIB.warnings : [],
  };
}

/* ------------------------------------------------------------------ streaming */
const FFMPEG_BIN = process.env.HOMEFLIX_FFMPEG || 'ffmpeg'; // the desktop app sets this to its bundled copy
const FFMPEG = (() => { try { return spawnSync(FFMPEG_BIN, ['-version']).status === 0; } catch { return false; } })();

function serveFile(req, res, file, type) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end('File missing'); }
  const range = req.headers.range;
  let start = 0, end = st.size - 1, code = 200;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      if (m[1] === '' && m[2] !== '') { start = Math.max(0, st.size - parseInt(m[2], 10)); }
      else { start = m[1] ? parseInt(m[1], 10) : 0; if (m[2]) end = Math.min(parseInt(m[2], 10), st.size - 1); }
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      code = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(code, headers);
  const stream = fs.createReadStream(file, { start, end });
  stream.pipe(res);
  res.on('close', () => stream.destroy());
  stream.on('error', () => res.end());
}

/* ---- music (songs, albums, playlists) lives in music.js ---- */
const music = require('./music')({ cfg, DATA, CACHE, sendJSON: (...a) => sendJSON(...a), readBody: (...a) => readBody(...a), serveFile, FFMPEG_BIN, hasFFmpeg: FFMPEG });
const albumlists = require('./albumlists')({ DATA, sendJSON: (...a) => sendJSON(...a), readBody: (...a) => readBody(...a), albums: () => music.albums() });
const wishlist = require('./wishlist')({ DATA, sendJSON: (...a) => sendJSON(...a), readBody: (...a) => readBody(...a), can: (hf, c) => can(hf, c), movies: () => LIB.movies, albums: () => music.albums(), tmdb: (p, q) => tmdb(p, q), hasTmdb: () => !!(cfg.tmdbApiKey && cfg.tmdbApiKey.trim()) });
const watchlist = require('./watchlist')({ DATA, sendJSON: (...a) => sendJSON(...a), readBody: (...a) => readBody(...a), can: (hf, c) => can(hf, c), lib: () => LIB });

/* ---- v3.0 file manager (fm.js, admin only) and downloads for offline use (dl.js) ---- */
const fm = require('./fm')({ cfg, sendJSON: (...a) => sendJSON(...a), readBody: (...a) => readBody(...a), rescan: () => { scan(); music.scan(); enrich(); }, save: () => saveConfig(), dataDir: DATA });
const dl = require('./dl')({
  CACHE, sendJSON: (...a) => sendJSON(...a), serveFile, FFMPEG_BIN, hasFFmpeg: FFMPEG, ffInfo: (f) => ffInfo(f), warmInfo: (f) => warmInfo(f), iosDirectOk: (f, i) => iosDirectOk(f, i),
  // id -> { file, kind: 'movie'|'episode'|'video'|'music' } (photos are not downloadable here); perms checks by kind can hook in here
  resolveItem: (id) => {
    if (LIB.photoIds.has(id)) return null;
    const f = LIB.files.get(id);
    if (f) return { file: f, kind: LIB.videoIds.has(id) ? 'video' : LIB.movies.some((x) => x.id === id) ? 'movie' : 'episode' };
    const mf = music.fileOf(id);
    return mf ? { file: mf, kind: 'music' } : null;
  },
});

/* ---- HLS ("compatibility mode"): one ffmpeg keeps converting ahead of where you are watching, so the sound is
 *      continuous (no popping). Any file plays on any device, including iPhones. Jumping ahead restarts the
 *      converter at that spot; it also pauses itself when it is far enough ahead, so it does not hog the computer. ---- */
const HLS_DIR = path.join(CACHE, 'hls');
const HLS_SEG = 6;
try { fs.rmSync(HLS_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
fs.mkdirSync(HLS_DIR, { recursive: true });

/* ---- what is inside a file: length, picture format, sound tracks (many .mkv files have several) ---- */
const infoCache = new Map();
function infoKey(file) {
  try { return file + ':' + fs.statSync(file).mtimeMs; } catch { return null; }
}
function ffInfo(file) {
  const key = infoKey(file);
  if (!key) return { duration: 0, video: null, audio: [] };
  if (infoCache.has(key)) return infoCache.get(key);
  let stderr = '';
  try { stderr = spawnSync(FFMPEG_BIN, ['-hide_banner', '-i', file], { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024 }).stderr || ''; } catch { /* ffmpeg missing */ }
  const info = parseInfo(stderr);
  if (info.duration > 0) infoCache.set(key, info);
  return info;
}
// The same thing without freezing the server: handlers call this first, so the blocking version above only ever finds the answer in the cache.
const infoJobs = new Map();
function warmInfo(file) {
  const key = infoKey(file);
  if (!key || infoCache.has(key) || !FFMPEG) return Promise.resolve();
  if (infoJobs.has(key)) return infoJobs.get(key);
  const job = new Promise((resolve) => {
    let err = '';
    let ff;
    try { ff = spawn(FFMPEG_BIN, ['-hide_banner', '-i', file], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] }); } catch { return resolve(); }
    const timer = setTimeout(() => { try { ff.kill(); } catch { /* gone */ } }, 20000);
    ff.stderr.on('data', (c) => { if (err.length < 16 * 1024 * 1024) err += c; });
    ff.on('error', () => { clearTimeout(timer); resolve(); });
    ff.on('close', () => {
      clearTimeout(timer);
      const info = parseInfo(err);
      if (info.duration > 0) infoCache.set(key, info);
      resolve();
    });
  }).finally(() => infoJobs.delete(key));
  infoJobs.set(key, job);
  return job;
}
function parseInfo(stderr) {
  const info = { duration: 0, video: null, audio: [] };
  try {
    const lines = stderr.split(/\r?\n/);
    const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
    if (d) info.duration = +d[1] * 3600 + +d[2] * 60 + parseFloat(d[3]);
    let cur = null;
    for (const line of lines) {
      const st = /^\s*Stream #\d+:\d+(?:\[[^\]]*\])?(?:\((\w+)\))?[^:]*:\s*(\w+):\s*(.*)$/.exec(line);
      if (st) {
        cur = null;
        const rest = st[3];
        if (st[2] === 'Audio') {
          const codec = (/^([\w-]+)/.exec(rest) || [])[1] || '';
          const ch = /,\s*(mono|stereo|\d\.\d(?:\([^)]*\))?|\d+ channels)/.exec(rest);
          cur = { n: info.audio.length, lang: st[1] && st[1] !== 'und' ? st[1] : '', codec: codec.toUpperCase(), channels: ch ? ch[1] : '', title: '' };
          info.audio.push(cur);
        } else if (st[2] === 'Video' && !info.video && !/attached pic/.test(rest)) {
          const size = /(\d{2,5})x(\d{2,5})/.exec(rest);
          const fps = /([\d.]+) fps/.exec(rest) || /([\d.]+) tbr/.exec(rest);
          const pix = /,\s*((?:yuv|yuvj|gbr|nv|rgb|gray|p0)\w*)/.exec(rest);
          info.video = { codec: ((/^([\w-]+)/.exec(rest) || [])[1] || '').toLowerCase(), w: size ? +size[1] : 0, h: size ? +size[2] : 0, fps: fps ? parseFloat(fps[1]) : 0, pix: pix ? pix[1] : '',
            tag: ((/\((\w{4}) \/ 0x[0-9a-f]+\)/i.exec(rest) || [])[1] || '').toLowerCase(), profile: ((/^[\w-]+\s*\(([^)]*)\)/.exec(rest) || [])[1] || '') };
        }
        continue;
      }
      const t = /^\s+title\s*:\s*(.+)$/.exec(line);
      if (t && cur && !cur.title) cur.title = t[1].trim();
    }
  } catch { /* unreadable output */ }
  return info;
}
// Can an iPhone play this file as it is? (shared by /api/playinfo and the downloads in dl.js)
// The iPhone shows a QuickTime logo (sound but no picture) when it cannot decode the picture. Typical causes:
// HEVC filed under the 'hev1' tag instead of 'hvc1', 10-bit or 4:4:4 H.264, MPEG-4/DivX/XviD. Those need converting.
function iosDirectOk(file, info) {
  const v = info.video;
  const a0 = info.audio[0] && info.audio[0].codec.toLowerCase();
  const pix = v ? v.pix : '';
  const okH264 = v && v.codec === 'h264' && /^yuvj?420p$/.test(pix) && !/10|4:4:4|4:2:2/.test(v.profile || '');
  const okHevc = v && v.codec === 'hevc' && /^yuv420p(10le)?$/.test(pix) && ['hvc1', 'dvh1'].includes(v.tag || '');
  const okVideo = !!(okH264 || okHevc);
  const okAudio = !a0 || ['aac', 'mp3', 'ac3', 'eac3', 'alac'].includes(a0);
  return ['.mp4', '.m4v', '.mov'].includes(path.extname(file).toLowerCase()) && okVideo && okAudio;
}
const probe = (file) => ffInfo(file);
const audioTracks = (file) => ffInfo(file).audio;

/* Surround files (5.1 / 7.1) sometimes carry no proper speaker layout, and ffmpeg then mixes them down to nothing useful.
   Name the layout ourselves, then mix to stereo with the centre (dialogue) kept loud. */
function audioFilter(file, a) {
  const t = audioTracks(file)[a];
  const ch = t ? (/^(\d+) channels$/.exec(t.channels) ? +RegExp.$1 : /^(\d)\.(\d)/.test(t.channels) ? +RegExp.$1 + +RegExp.$2 : 0) : 0;
  if (ch === 6) return 'channelmap=map=0|1|2|3|4|5:channel_layout=5.1,pan=stereo|FL=FL+0.707*FC+0.5*LFE+0.707*BL|FR=FR+0.707*FC+0.5*LFE+0.707*BR,alimiter=limit=0.95';
  if (ch === 8) return 'channelmap=map=0|1|2|3|4|5|6|7:channel_layout=7.1,pan=stereo|FL=FL+0.707*FC+0.5*LFE+0.5*BL+0.5*SL|FR=FR+0.707*FC+0.5*LFE+0.5*BR+0.5*SR,alimiter=limit=0.95';
  return '';
}

// Pieces are cut every 6 seconds on the dot, so the picture is made at a "round" frame rate (6 s is a whole number of frames).
function outFps(info) {
  let f = (info.video && info.video.fps) || 24;
  if (f >= 45) f /= 2;
  return [24, 25, 30].reduce((best, c) => (Math.abs(c - f) < Math.abs(best - f) ? c : best), 24);
}

const SESSIONS = new Map();
const MAX_SESSIONS = 2;
const AHEAD_PAUSE = 40; // stop converting when this many pieces (4 minutes) are ready beyond what you are watching
const AHEAD_RESUME = 18;
const segDir = (id, a, h) => path.join(HLS_DIR, `${id}-a${a}-h${h}`);

function stopSession(s) {
  s.running = false;
  s.killed = true;
  try { s.proc.kill('SIGKILL'); } catch { /* already gone */ }
}

function startSession(id, file, a, h, seg) {
  const key = `${id}:${a}:${h}`;
  const old = SESSIONS.get(key);
  if (old) stopSession(old);
  const live = [...SESSIONS.values()].filter((x) => x.running && x !== old).sort((x, y) => x.touched - y.touched);
  while (live.length >= MAX_SESSIONS) stopSession(live.shift()); // the computer only converts a couple of things at once
  const info = probe(file);
  const dir = segDir(id, a, h);
  fs.mkdirSync(dir, { recursive: true });
  const fps = outFps(info);
  const gop = String(fps * HLS_SEG);
  const start = seg * HLS_SEG;
  const maxH = h || 1080;
  const kbps = maxH <= 480 ? 1200 : maxH <= 720 ? 3000 : 8000;
  const af = audioFilter(file, a);
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-ss', String(start), '-i', file,
    '-map', '0:v:0', '-map', `0:a:${a}?`, '-sn', '-dn',
    '-vf', `fps=${fps},scale=-2:'min(ih,${maxH})'`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', kbps + 'k', '-bufsize', kbps * 2 + 'k',
    '-bf', '0', '-pix_fmt', 'yuv420p', '-g', gop, '-keyint_min', gop, '-sc_threshold', '0',
    '-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '160k', ...(af ? ['-af', af] : []),
    '-output_ts_offset', String(start), '-muxdelay', '0', '-muxpreload', '0',
    '-f', 'hls', '-hls_time', String(HLS_SEG), '-hls_list_size', '0', '-hls_flags', 'temp_file+independent_segments',
    '-start_number', String(seg), '-hls_segment_filename', path.join(dir, 's%d.ts'), path.join(dir, `o${seg}.m3u8`),
  ];
  const s = { key, id, file, a, h, dir, start: seg, high: seg - 1, last: seg, touched: Date.now(), running: true, killed: false, paused: false, done: false, failed: false, err: '', proc: null };
  s.proc = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  s.proc.stderr.on('data', (d) => { s.err = (s.err + d).slice(-2000); });
  s.proc.on('error', (e) => { s.running = false; s.failed = true; s.err = String(e.message); });
  s.proc.on('close', (code) => {
    s.running = false;
    if (s.killed) return;
    if (code === 0) s.done = true; else s.failed = true;
  });
  SESSIONS.set(key, s);
  return s;
}

// Housekeeping once a second: note how far each conversion has got, pause the ones far ahead, drop idle ones.
function highOf(s) {
  let names = [];
  try { names = fs.readdirSync(s.dir); } catch { return; }
  const have = new Set();
  for (const f of names) { const m = /^s(\d+)\.ts$/.exec(f); if (m) have.add(+m[1]); }
  let n = s.start;
  while (have.has(n)) n++;
  s.high = n - 1;
}
setInterval(() => {
  const now = Date.now();
  for (const [key, s] of SESSIONS) {
    if (s.running) {
      highOf(s);
      if (s.high - s.last > AHEAD_PAUSE) { s.paused = true; stopSession(s); }
    }
    if (now - s.touched > 3 * 60000) { stopSession(s); }
    if (now - s.touched > 15 * 60000) SESSIONS.delete(key);
  }
}, 1000).unref();
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0));
process.on('exit', () => { for (const s of SESSIONS.values()) { try { s.proc.kill('SIGKILL'); } catch { /* ignore */ } } });

async function hlsGet(id, file, a, h, n, aborted) {
  const key = `${id}:${a}:${h}`;
  const dest = path.join(segDir(id, a, h), `s${n}.ts`);
  let s = SESSIONS.get(key);
  if (s) { s.touched = Date.now(); s.last = n; }
  if (fs.existsSync(dest)) {
    // paused far ahead earlier: carry on once the viewer has caught up a bit
    if (s && !s.running && s.paused && !s.failed && s.high - n < AHEAD_RESUME) { highOf(s); startSession(id, file, a, h, s.high + 1); }
    return dest;
  }
  if (!(s && s.running && n >= s.start && n <= s.high + 8)) s = startSession(id, file, a, h, n);
  let restarts = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    if (aborted()) throw new Error('cancelled');
    if (fs.existsSync(dest)) return dest;
    if (!s.running) {
      if (s.failed) throw new Error(s.err.trim() || 'ffmpeg failed');
      if (s.done) throw new Error('past the end');
      const cur = SESSIONS.get(key);
      if (cur && cur !== s && cur.running && n >= cur.start && n <= cur.high + 8) s = cur;
      else if (restarts++ < 3) s = startSession(id, file, a, h, n);
      else throw new Error('could not start the converter');
    }
    await sleep(60);
  }
  throw new Error('timed out');
}

function trimHls(maxBytes = 3 * 1024 ** 3) {
  try {
    const files = [];
    for (const d of fs.readdirSync(HLS_DIR)) {
      const dd = path.join(HLS_DIR, d);
      for (const f of fs.readdirSync(dd)) {
        if (!/\.ts$/.test(f)) continue;
        const p = path.join(dd, f);
        const st = fs.statSync(p);
        files.push({ p, size: st.size, t: st.mtimeMs });
      }
    }
    let total = files.reduce((n, f) => n + f.size, 0);
    files.sort((x, y) => x.t - y.t);
    for (const f of files) {
      if (total <= maxBytes) break;
      try { fs.unlinkSync(f.p); total -= f.size; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

function hlsPlaylist(res, file, a, h, token) {
  const { duration } = probe(file);
  if (!duration) { res.writeHead(500); return res.end('Could not read the length of this video'); }
  const count = Math.ceil(duration / HLS_SEG);
  const q = [a ? 'a=' + a : '', h ? 'h=' + h : '', token ? 'token=' + token : ''].filter(Boolean).join('&');
  let out = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-TARGETDURATION:${HLS_SEG}\n#EXT-X-MEDIA-SEQUENCE:0\n`;
  for (let i = 0; i < count; i++) {
    const len = i === count - 1 ? duration - i * HLS_SEG : HLS_SEG;
    out += `#EXTINF:${len.toFixed(3)},\n${i}.ts${q ? '?' + q : ''}\n`;
  }
  out += '#EXT-X-ENDLIST\n';
  res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' });
  res.end(out);
}

let hlsWrites = 0;
function hlsServeSegment(req, res, id, file, n, a, h) {
  const { duration } = probe(file);
  if (!duration || n * HLS_SEG >= duration) { res.writeHead(404); return res.end(); }
  let gone = false;
  res.on('close', () => { gone = true; });
  hlsGet(id, file, a, h, n, () => gone).then((dest) => {
    if (++hlsWrites % 20 === 0) trimHls();
    serveFile(req, res, dest, 'video/mp2t');
  }).catch((e) => {
    if (gone) return;
    console.warn(`[hls] piece ${n} failed: ${e.message}`);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Conversion failed: ' + e.message);
  });
}

/* ---- home-video covers: the same preview picture File Explorer shows, or else a frame from the video.
 *      Nothing is looked up online. ---- */
const THUMBS = path.join(CACHE, 'thumbs');
fs.mkdirSync(THUMBS, { recursive: true });
const thumbJobs = new Map();
const thumbFailed = new Set();

// Inside the desktop app, Windows/macOS can hand us the system's own thumbnail (what Explorer/Finder shows).
const NATIVE_IMAGE = globalThis.__HF_NATIVE_IMAGE || (() => {
  try { return process.versions.electron ? require('electron').nativeImage : null; } catch { return null; }
})();
// Formats the system makes previews for out of the box. Others (like .mkv) go straight to a frame grab.
const OS_THUMB_EXT = new Set(['mp4', 'm4v', 'mov', 'wmv', 'avi', 'mpg', 'mpeg']);

async function osThumb(file, out) {
  if (!NATIVE_IMAGE || typeof NATIVE_IMAGE.createThumbnailFromPath !== 'function' || !OS_THUMB_EXT.has(extOf(file))) return false;
  try {
    const img = await Promise.race([
      NATIVE_IMAGE.createThumbnailFromPath(file, { width: 640, height: 360 }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 8000)),
    ]);
    if (!img || img.isEmpty()) return false;
    const buf = img.toJPEG(85);
    if (!buf || !buf.length) return false;
    const tmp = `${out}.part${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, out);
    return true;
  } catch { return false; } // no preview available from the system: fall back to a frame grab
}

// Small shared limit so a big grid of videos/photos does not start dozens of ffmpeg processes at once.
const SLOT_MAX = 3;
let slotsUsed = 0;
const slotQueue = [];
function hlsSlot() {
  if (slotsUsed < SLOT_MAX) { slotsUsed++; return Promise.resolve(); }
  return new Promise((resolve) => slotQueue.push(resolve));
}
function hlsRelease() {
  const next = slotQueue.shift();
  if (next) next(); else slotsUsed = Math.max(0, slotsUsed - 1);
}

function videoThumb(id) {
  const out = path.join(THUMBS, id + '.jpg');
  if (fs.existsSync(out)) return Promise.resolve(out);
  const file = LIB.files.get(id);
  if (!file || thumbFailed.has(id) || (!FFMPEG && !NATIVE_IMAGE)) return Promise.resolve(null);
  if (thumbJobs.has(id)) return thumbJobs.get(id);
  const grab = (ss) => new Promise((resolve) => {
    if (!FFMPEG) return resolve(false);
    const tmp = `${out}.part${process.pid}`;
    const ff = spawn(FFMPEG_BIN, [
      // seek a little in, then let ffmpeg pick the most representative of the next 60 frames (skips black fade-ins)
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', String(ss), '-i', file,
      '-frames:v', '1', '-vf', "thumbnail=60,scale='min(640,iw)':-2", '-q:v', '4', '-f', 'image2', '-y', tmp,
    ], { stdio: 'ignore' });
    ff.on('error', () => resolve(false));
    ff.on('close', (code) => {
      try { if (code === 0 && fs.statSync(tmp).size > 0) { fs.renameSync(tmp, out); return resolve(true); } } catch { /* fall through */ }
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      resolve(false);
    });
  });
  const job = (async () => {
    await hlsSlot(); // share the converter's limit so a big grid of videos does not start dozens of ffmpeg processes
    try {
      const ok = (await osThumb(file, out)) || (await grab(2)) || (await grab(0)); // very short clips have no frame at 2 seconds
      if (!ok) thumbFailed.add(id);
      return ok ? out : null;
    } finally { hlsRelease(); }
  })();
  thumbJobs.set(id, job);
  const forget = () => thumbJobs.delete(id);
  job.then(forget, forget);
  return job;
}

/* ---- hover preview: a few snapshots spread across the video, so you can tell which video it is ---- */
const PREVIEW_FRAMES = 8;
const frameJobs = new Map();
function videoFrame(id, n) {
  const out = path.join(THUMBS, `${id}_f${n}.jpg`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  const file = LIB.files.get(id);
  if (!file || !FFMPEG || n < 0 || n >= PREVIEW_FRAMES) return Promise.resolve(null);
  const k = `${id}:${n}`;
  if (frameJobs.has(k)) return frameJobs.get(k);
  const job = (async () => {
    await hlsSlot();
    try {
      const { duration } = probe(file);
      const t = duration > 0 ? duration * (n + 0.5) / PREVIEW_FRAMES : 0;
      const tmp = `${out}.part${process.pid}`;
      const ok = await new Promise((resolve) => {
        const ff = spawn(FFMPEG_BIN, [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', t.toFixed(2), '-i', file,
          '-frames:v', '1', '-vf', "scale='min(480,iw)':-2", '-q:v', '5', '-f', 'image2', '-y', tmp,
        ], { stdio: 'ignore' });
        ff.on('error', () => resolve(false));
        ff.on('close', (code) => {
          try { if (code === 0 && fs.statSync(tmp).size > 0) { fs.renameSync(tmp, out); return resolve(true); } } catch { /* fall through */ }
          try { fs.unlinkSync(tmp); } catch { /* ignore */ }
          resolve(false);
        });
      });
      return ok ? out : null;
    } finally { hlsRelease(); }
  })();
  frameJobs.set(k, job);
  const forget = () => frameJobs.delete(k);
  job.then(forget, forget);
  return job;
}

/* ---- which home videos are shot vertically (phone held upright) and which horizontally ---- */
const ORIENT_FILE = path.join(CACHE, 'orientation.json');
let ORIENT = {};
try { ORIENT = JSON.parse(fs.readFileSync(ORIENT_FILE, 'utf8')); } catch { /* first run */ }
let orientPending = 0, orientRunning = false;

function probeOrientation(file) {
  return new Promise((resolve) => {
    let err = '';
    let ff;
    try { ff = spawn(FFMPEG_BIN, ['-hide_banner', '-nostdin', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] }); }
    catch { return resolve(null); }
    const timer = setTimeout(() => { try { ff.kill(); } catch { /* gone */ } }, 20000);
    ff.stderr.on('data', (d) => { if (err.length < 200000) err += d; });
    ff.on('error', () => { clearTimeout(timer); resolve(null); });
    ff.on('close', () => {
      clearTimeout(timer);
      const v = /Video:[^\n]*?,\s*(\d{2,5})x(\d{2,5})[\s,\[]/.exec(err);
      if (!v) return resolve(null);
      let w = +v[1], h = +v[2];
      const rot = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(err) || /\brotate\s*:\s*(-?\d+)/.exec(err);
      if (rot && Math.round(Math.abs(+rot[1])) % 180 === 90) [w, h] = [h, w]; // phones often store upright clips sideways + a rotate flag
      resolve(h > w ? 'v' : 'h');
    });
  });
}

async function probeOrientations() {
  if (orientRunning || !FFMPEG) return;
  const todo = LIB.videos.filter((v) => ORIENT[v.id]?.k !== `${v.size}:${Math.floor(v.added)}`);
  orientPending = todo.length;
  if (!todo.length) return;
  orientRunning = true;
  let i = 0, sinceSave = 0;
  const worker = async () => {
    while (i < todo.length) {
      const v = todo[i++];
      const file = LIB.files.get(v.id);
      const o = file ? await probeOrientation(file) : null;
      ORIENT[v.id] = { k: `${v.size}:${Math.floor(v.added)}`, o: o || 'h' };
      orientPending = Math.max(0, orientPending - 1);
      if (++sinceSave >= 20) { sinceSave = 0; try { fs.writeFileSync(ORIENT_FILE, JSON.stringify(ORIENT)); } catch { /* ignore */ } }
    }
  };
  await Promise.all([worker(), worker()]);
  try { fs.writeFileSync(ORIENT_FILE, JSON.stringify(ORIENT)); } catch { /* ignore */ }
  orientPending = 0;
  orientRunning = false;
  if (LIB.videos.some((v) => ORIENT[v.id]?.k !== `${v.size}:${Math.floor(v.added)}`)) probeOrientations(); // videos added while we were busy
}

/* ---- photo thumbnails: small copies so a folder with hundreds of photos opens fast ---- */
const photoJobs = new Map();
function photoThumb(id) {
  const file = LIB.files.get(id);
  if (!file) return Promise.resolve(null);
  const out = path.join(THUMBS, id + '.jpg');
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!FFMPEG) return Promise.resolve(file); // no ffmpeg: show the photo itself
  if (photoJobs.has(id)) return photoJobs.get(id);
  const job = (async () => {
    await hlsSlot();
    try {
      const tmp = `${out}.part${process.pid}`;
      const ok = await new Promise((resolve) => {
        const ff = spawn(FFMPEG_BIN, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-frames:v', '1',
          '-vf', "scale='min(480,iw)':-2", '-q:v', '5', '-f', 'image2', '-y', tmp], { stdio: 'ignore' });
        ff.on('error', () => resolve(false));
        ff.on('close', (code) => {
          try { if (code === 0 && fs.statSync(tmp).size > 0) { fs.renameSync(tmp, out); return resolve(true); } } catch { /* fall through */ }
          try { fs.unlinkSync(tmp); } catch { /* ignore */ }
          resolve(false);
        });
      });
      return ok ? out : file; // could not shrink it: use the original
    } finally { hlsRelease(); }
  })();
  photoJobs.set(id, job);
  const forget = () => photoJobs.delete(id);
  job.then(forget, forget);
  return job;
}

/* ---- deleting a photo: Recycle Bin when Windows allows it, otherwise a visible "_HomeFlix Deleted" folder ---- */
const DELETED_DIR = '_HomeFlix Deleted';
async function removeFile(x, root) {
  if (!fs.existsSync(x)) return 'recycle'; // already gone
  let shell = null;
  try { shell = require('electron').shell; } catch { /* running without the desktop app */ }
  if (shell && typeof shell.trashItem === 'function') {
    for (let i = 0; i < 3; i++) { // a second try helps when something (like a preview) still has the file open for a moment
      try { await shell.trashItem(x); return 'recycle'; } catch { await sleep(300); }
    }
  }
  // No Recycle Bin for this drive (USB / network drives often have none): move it aside instead of failing.
  const bin = path.join(root, DELETED_DIR);
  fs.mkdirSync(bin, { recursive: true });
  let dest = path.join(bin, path.basename(x));
  if (fs.existsSync(dest)) dest = path.join(bin, Date.now() + '_' + path.basename(x));
  try { fs.renameSync(x, dest); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(x, dest); fs.unlinkSync(x);
  }
  return 'folder';
}

/* ---- watch progress, kept per person, so each account has its own "Continue Watching" on every device ---- */
const PROG_FILE = path.join(DATA, 'progress.json');
let PROG = {};
try { PROG = JSON.parse(fs.readFileSync(PROG_FILE, 'utf8')); } catch { /* first run */ }
// older versions kept one shared list: { id: {t,d,u} }. Move it under the name "_".
if (Object.values(PROG).some((v) => v && typeof v.t === 'number')) PROG = { _: PROG };
let progTimer = null;
const saveProgSoon = () => {
  clearTimeout(progTimer);
  progTimer = setTimeout(() => { try { fs.writeFileSync(PROG_FILE, JSON.stringify(PROG)); } catch { /* ignore */ } }, 1000);
};
function progOf(user) {
  if (!PROG[user]) {
    // the first named account takes over what was watched before accounts existed
    if (user !== '_' && PROG._) { PROG[user] = PROG._; delete PROG._; saveProgSoon(); }
    else PROG[user] = {};
  }
  return PROG[user];
}
function mergeProgress(user, body) {
  const mine = progOf(user);
  for (const [id, r] of Object.entries(body || {})) {
    if (!/^[a-f0-9]{12}$/.test(id) || !r || !Number.isFinite(r.t) || !Number.isFinite(r.d) || !Number.isFinite(r.u)) continue;
    if (!mine[id] || r.u >= mine[id].u) mine[id] = { t: r.t, d: r.d, u: r.u };
  }
  saveProgSoon();
}

function srtToVtt(txt) {
  return 'WEBVTT\n\n' + txt.replace(/^\uFEFF/, '').replace(/\r+/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
}

/* ------------------------------------------------------------------ http */
// The web UI files: sent compressed, and a quick "not changed" answer when the browser already has the current copy.
const staticCache = new Map(); // file -> { tag, raw, gz }
function serveStatic(req, res, file) {
  const st = fs.statSync(file);
  const tag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  const hdr = { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: tag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, hdr); return res.end(); }
  let e = staticCache.get(file);
  if (!e || e.tag !== tag) {
    const raw = fs.readFileSync(file);
    e = { tag, raw, gz: /\.(html|js|css|json|svg|txt)$/i.test(file) && raw.length > 1024 ? zlib.gzipSync(raw, { level: 6 }) : null };
    if (staticCache.size > 200) staticCache.clear();
    staticCache.set(file, e);
  }
  if (e.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    res.writeHead(200, { ...hdr, 'Content-Encoding': 'gzip', 'Content-Length': e.gz.length });
    return res.end(e.gz);
  }
  res.writeHead(200, { ...hdr, 'Content-Length': e.raw.length });
  res.end(e.raw);
}

const sendJSON = (res, obj, code = 200) => {
  const body = Buffer.from(JSON.stringify(obj));
  const hdr = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Vary': 'Accept-Encoding' };
  // Big lists (the whole library) shrink to about a fifth, which matters on a phone away from home.
  if (body.length > 1024 && /\bgzip\b/.test((res.req && res.req.headers['accept-encoding']) || '')) {
    return zlib.gzip(body, { level: 5 }, (err, z) => {
      if (err) { res.writeHead(code, { ...hdr, 'Content-Length': body.length }); return res.end(body); }
      res.writeHead(code, { ...hdr, 'Content-Encoding': 'gzip', 'Content-Length': z.length });
      res.end(z);
    });
  }
  res.writeHead(code, { ...hdr, 'Content-Length': body.length });
  res.end(body);
};

function readBody(req, limit = 100000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) { reject(new Error('Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Only answer requests addressed to localhost, an IP, or a plain machine name. This blocks "DNS rebinding"
// tricks where a random website tries to talk to HomeFlix through your browser.
const hostOk = (h) => {
  if (cfg.remote) return true; // every request must log in anyway
  h = (h || '').replace(/:\d+$/, '');
  return h === 'localhost' || h === '[::1]' || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || /\.local$/i.test(h) || (h !== '' && !h.includes('.'));
};

const onlyHere = (res) => sendJSON(res, { error: 'Only available on the computer running HomeFlix' }, 403);
const needAdmin = (res) => sendJSON(res, { error: 'Only an administrator can do that' }, 403);

const LOGIN_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HomeFlix</title><link rel="stylesheet" href="/theme.css"><style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg,#000);color:var(--text,#eee);font:16px system-ui,sans-serif}
form{width:min(340px,88vw);background:var(--panel,#111);padding:28px;border-radius:14px;box-shadow:0 10px 40px #000a}
h1{margin:0 0 18px;color:var(--accent,#e50914);letter-spacing:1px}input{width:100%;box-sizing:border-box;margin:6px 0;padding:12px;border-radius:8px;border:1px solid #333;background:var(--bg,#000);color:var(--text,#fff);font-size:16px}
button{width:100%;margin-top:12px;padding:12px;border:0;border-radius:8px;background:var(--accent,#e50914);color:#fff;font-size:16px;font-weight:700;cursor:pointer}
#e{color:#ff7a7a;min-height:20px;margin-top:10px;font-size:14px}</style></head><body>
<form id="f"><h1>HOMEFLIX</h1><input id="n" placeholder="Name" autocomplete="username" autocapitalize="none"><input id="p" type="password" placeholder="Password" autocomplete="current-password">
<button>Log in</button><div id="e"></div></form><script>
document.getElementById('f').onsubmit=async(ev)=>{ev.preventDefault();const e=document.getElementById('e');e.textContent='';
try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-HomeFlix':'1'},body:JSON.stringify({name:document.getElementById('n').value,password:document.getElementById('p').value})});
const j=await r.json();if(r.ok)location.href='/';else e.textContent=j.error||'Could not log in';}catch(x){e.textContent='Could not reach the server';}};
</script></body></html>`;

/* ---- addresses to type into the phone ---- */
let tsCache = { t: 0, v: null };
function tailscaleInfo() {
  if (Date.now() - tsCache.t < 20000) return tsCache.v;
  let v = { installed: false, running: false, dns: '', ips: [] };
  const bins = process.platform === 'win32'
    ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'), 'tailscale']
    : ['tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];
  for (const bin of bins) {
    try {
      const r = spawnSync(bin, ['status', '--json'], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      if (r.error && r.error.code === 'ENOENT') continue;
      v.installed = true;
      const j = JSON.parse(r.stdout || '{}');
      if (j.Self) {
        v.running = j.BackendState === 'Running';
        v.dns = String(j.Self.DNSName || '').replace(/\.$/, '');
        v.ips = (j.Self.TailscaleIPs || []).filter((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x));
      }
      break;
    } catch { v.installed = v.installed || false; }
  }
  tsCache = { t: Date.now(), v };
  return v;
}
function addresses() {
  const out = [];
  const ts = tailscaleInfo();
  if (ts.dns) out.push({ kind: 'tailscale', label: 'Anywhere (Tailscale name)', url: `http://${ts.dns}:${cfg.port}` });
  for (const ip of ts.ips) out.push({ kind: 'tailscale', label: 'Away address (Tailscale) — type this under Away in the phone app', url: `http://${ip}:${cfg.port}` });
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      if (ts.ips.includes(i.address)) continue;
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) out.push({ kind: 'lan', label: 'Home address (same Wi-Fi, no VPN needed) — type this under Home in the phone app', url: `http://${i.address}:${cfg.port}` });
    }
  }
  return { addresses: out, tailscale: ts };
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req.headers.host)) { res.writeHead(403); return res.end('Forbidden'); }
    const u = new URL(req.url, 'http://localhost');
    const p = decodeURIComponent(u.pathname);
    let m;

    // Anything that changes state must carry our own header; other websites cannot send it cross-origin.
    if (req.method === 'POST' && req.headers['x-homeflix'] !== '1') { res.writeHead(403); return res.end('Forbidden'); }

    // "Remote access off" must also shut out a proxy running on this computer (Tailscale Funnel connects from 127.0.0.1).
    if (!cfg.remote && (req.headers['x-forwarded-for'] || req.headers.forwarded || req.headers['tailscale-user-login'])) {
      const l = auth.who(req, u, false);
      if (!(l && l.local)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Remote access to HomeFlix is turned off.'); }
    }

    if (p === '/theme.css' && req.method === 'GET') { // public: only colours
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(themeCss());
    }
    if (p === '/api/theme' && req.method === 'GET') { // public: only colours (the login page and the phone's first screen use it)
      res.setHeader('Cache-Control', 'no-cache');
      return sendJSON(res, themeFull());
    }

    if (p === '/api/login' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req, 4000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      const r = await auth.login(body.name, body.password, auth.clientIp(req));
      if (r.error) return sendJSON(res, { error: r.error }, r.code);
      res.setHeader('Set-Cookie', auth.sessionCookie(r.token));
      return sendJSON(res, { token: r.token, user: r.user, admin: r.admin });
    }

    const hf = auth.who(req, u, !cfg.remote);
    req.hf = hf;
    if (!hf) {
      if (req.method === 'GET' && (p === '/' || p === '/index.html' || p === '/login')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(LOGIN_PAGE);
      }
      return sendJSON(res, { error: 'login' }, 401);
    }
    if (p === '/api/me') return sendJSON(res, { user: hf.user, admin: hf.admin, local: hf.local, perms: hf.perms });
    if (p === '/api/logout' && req.method === 'POST') {
      auth.logout(hf.token);
      res.setHeader('Set-Cookie', 'hf=; Path=/; Max-Age=0');
      return sendJSON(res, { ok: true });
    }

    // Refuse direct access by id when this account may not use that kind of item (admins and the local window can use everything).
    if (!hf.admin && (m = p.match(/^\/(?:stream|photo|subs|audio)\/([a-f0-9]{12})$|^\/hls\/([a-f0-9]{12})\/|^\/img\/([a-f0-9]{12})\/(?:poster|backdrop|still|art|frame[0-7])$|^\/api\/playinfo\/([a-f0-9]{12})$|^\/api\/dl\/([a-f0-9]{12})\//))) {
      const id = m[1] || m[2] || m[3] || m[4] || m[5];
      const c = catOfId(id);
      if (c && !can(hf, c)) return noAccess(res);
      if (m[5] && !can(hf, 'download')) return noAccess(res);
    }
    if (await music.handle(req, res, u, p, hf)) return;
    if (await wishlist.handle(req, res, u, p, hf)) return;
    if (await watchlist.handle(req, res, u, p, hf)) return;
    if (await albumlists.handle(req, res, u, p, hf)) return;
    if (await fm.handle(req, res, u, p, hf)) return; // v3.0 file manager (admin check is inside fm.js)
    if (await dl.handle(req, res, u, p, hf)) return; // v3.0 downloads

    if (p === '/api/theme' && req.method === 'POST') {
      if (!hf.admin) return needAdmin(res);
      let body;
      try { body = JSON.parse(await readBody(req, 2000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      cfg.theme = body && body.reset ? { ...THEME_DEFAULT } : cleanTheme({ ...cfg.theme, ...body });
      saveConfig();
      return sendJSON(res, themeFull());
    }

    // ---- remote access and accounts: only from the window on this computer ----
    if (p === '/api/remote' && req.method === 'GET') {
      if (!hf.local) return onlyHere(res);
      return sendJSON(res, { enabled: !!cfg.remote, port: cfg.port, ...addresses(), users: auth.list() });
    }
    if (p === '/api/remote' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req, 2000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      const want = !!body.enabled;
      // An administrator on any device may switch remote access OFF (a kill switch). Switching it on needs the computer itself.
      if (!hf.local && !(hf.admin && !want)) return onlyHere(res);
      if (want && !auth.count()) return sendJSON(res, { error: 'Add a person first (People section), then turn this on.' }, 400);
      cfg.remote = want;
      saveConfig();
      sendJSON(res, { ok: true, enabled: cfg.remote });
      setTimeout(applyBind, 300);
      return;
    }
    // People: administrators only, from any device (the window on the computer itself counts as an administrator)
    if (p === '/api/users' && req.method === 'GET') {
      if (!hf.admin) return needAdmin(res);
      return sendJSON(res, { users: auth.list() });
    }
    if (p === '/api/users' && req.method === 'POST') {
      if (!hf.admin) return needAdmin(res);
      let body;
      try { body = JSON.parse(await readBody(req, 4000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      if (!body || typeof body !== 'object') return sendJSON(res, { error: 'Bad request' }, 400);
      const alias = { password: 'setpassword', admin: 'setadmin', remove: 'delete' }; // names the older settings page used
      body.action = alias[body.action] || body.action;
      let users;
      try { users = await auth.manage(hf, body); }
      catch (e) { return sendJSON(res, { error: e.message }, e.code || 400); }
      if (body.action === 'delete' && body.purge === true) { // optional: also wipe their Continue Watching and playlists (default: keep)
        const nm = String(body.name).toLowerCase();
        for (const k of Object.keys(PROG)) if (k.toLowerCase() === nm) delete PROG[k];
        saveProgSoon();
        music.forgetUser(body.name);
        albumlists.forgetUser(body.name);
      }
      if (!auth.count() && cfg.remote) { cfg.remote = false; saveConfig(); setTimeout(applyBind, 300); }
      return sendJSON(res, { ok: true, users });
    }

    if (p === '/api/library') return sendJSON(res, publicLibrary(req));
    if (p === '/api/status') return sendJSON(res, status);
    if (p === '/api/rescan' && req.method === 'POST') {
      scan();
      music.scan();
      enrich(u.searchParams.get('refresh') === '1');
      return sendJSON(res, { ok: true });
    }
    if (p === '/api/tmdb-search' && req.method === 'GET') {
      if (!hf.admin) return needAdmin(res);
      if (!cfg.tmdbApiKey) return sendJSON(res, { error: 'Add your TMDB key in Settings first' }, 400);
      const kind = u.searchParams.get('kind') === 'tv' ? 'tv' : 'movie';
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return sendJSON(res, { results: [] });
      try { return sendJSON(res, { results: await searchCandidates(kind, q, +u.searchParams.get('year') || null) }); }
      catch (e) { return sendJSON(res, { error: e.message }, 502); }
    }
    if (p === '/api/photo/delete' && req.method === 'POST') {
      if (!hf.admin) return needAdmin(res);
      let body;
      try { body = JSON.parse(await readBody(req, 2000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      const file = LIB.photoIds.has(body.id) ? LIB.files.get(body.id) : null;
      if (!file) return sendJSON(res, { error: 'Not found' }, 404);
      const x = path.resolve(file);
      const root = cfg.videoFolders.map((r) => path.resolve(r)).find((r) => x.startsWith(r + path.sep));
      if (!root) return sendJSON(res, { error: 'Not inside your video folders' }, 403); // never touch anything outside them
      let how = 'recycle';
      try { how = await removeFile(x, root); }
      catch (e) { return sendJSON(res, { error: 'Could not delete: ' + e.message }, 500); }
      LIB.photos = LIB.photos.filter((ph) => ph.id !== body.id);
      LIB.photoIds.delete(body.id);
      LIB.files.delete(body.id);
      try { fs.unlinkSync(path.join(THUMBS, body.id + '.jpg')); } catch { /* none */ }
      return sendJSON(res, { ok: true, how });
    }
    if (p === '/api/match' && req.method === 'POST') {
      if (!hf.admin) return needAdmin(res);
      let body;
      try { body = JSON.parse(await readBody(req, 2000)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      const it = [...LIB.movies, ...LIB.shows].find((x) => x.id === body.id);
      if (!it) return sendJSON(res, { error: 'Not found' }, 404);
      if (body.tmdbId == null) { delete MATCH[it.id]; rememberPin(it, null); } // back to automatic matching
      else if (Number.isInteger(body.tmdbId) && body.tmdbId > 0) { MATCH[it.id] = body.tmdbId; rememberPin(it, body.tmdbId); }
      else return sendJSON(res, { error: 'Bad request' }, 400);
      saveMatch();
      forgetMeta(it);
      try { await enrichOne(it, true); } catch (e) { return sendJSON(res, { error: e.message }, 502); }
      saveMeta();
      return sendJSON(res, { ok: true });
    }
    if (p === '/api/progress' && req.method === 'GET') return sendJSON(res, progOf(hf.user));
    if (p === '/api/progress' && req.method === 'POST') {
      try { mergeProgress(hf.user, JSON.parse(await readBody(req, 500000))); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      return sendJSON(res, { ok: true });
    }
    if (p === '/api/config' && req.method === 'GET') {
      if (!hf.local) return onlyHere(res);
      return sendJSON(res, { movieFolders: cfg.movieFolders, tvFolders: cfg.tvFolders, videoFolders: cfg.videoFolders, musicFolders: cfg.musicFolders, musicLookup: cfg.musicLookup !== false, tmdbApiKey: cfg.tmdbApiKey });
    }
    if (p === '/api/config' && req.method === 'POST') {
      if (!hf.local) return onlyHere(res);
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return sendJSON(res, { error: 'Bad request' }, 400); }
      const list = (a) => [].concat(a || []).map((s) => String(s).trim()).filter(Boolean);
      cfg.movieFolders = list(body.movieFolders);
      cfg.tvFolders = list(body.tvFolders);
      if (Array.isArray(body.videoFolders)) cfg.videoFolders = list(body.videoFolders);
      if (Array.isArray(body.musicFolders)) cfg.musicFolders = list(body.musicFolders);
      if (typeof body.musicLookup === 'boolean') cfg.musicLookup = body.musicLookup;
      if (typeof body.tmdbApiKey === 'string') cfg.tmdbApiKey = body.tmdbApiKey.trim();
      saveConfig();
      scan();
      music.scan();
      enrich();
      return sendJSON(res, { ok: true, warnings: LIB.warnings });
    }

    if ((m = p.match(/^\/(?:stream|photo)\/([a-f0-9]{12})$/))) {
      const file = LIB.files.get(m[1]);
      if (!file) { res.writeHead(404); return res.end('Not found'); }
      return serveFile(req, res, file, MIME[path.extname(file).toLowerCase()] || 'video/mp4');
    }

    if ((m = p.match(/^\/hls\/([a-f0-9]{12})\/(index\.m3u8|(\d{1,6})\.ts)$/))) {
      const file = LIB.files.get(m[1]);
      if (!file || !FFMPEG) { res.writeHead(404); return res.end('This needs ffmpeg'); }
      const a = Math.max(0, Math.min(31, parseInt(u.searchParams.get('a'), 10) || 0)); // which sound track
      const h = [480, 720, 1080].includes(parseInt(u.searchParams.get('h'), 10)) ? parseInt(u.searchParams.get('h'), 10) : 0; // 0 = best (up to 1080p)
      await warmInfo(file);
      if (m[2] === 'index.m3u8') return hlsPlaylist(res, file, a, h, u.searchParams.get('token'));
      return hlsServeSegment(req, res, m[1], file, +m[3], a, h);
    }

    // What should a player do with this file? Phones use this to decide between playing the file itself and the converted stream.
    if ((m = p.match(/^\/api\/playinfo\/([a-f0-9]{12})$/))) {
      const file = LIB.files.get(m[1]);
      if (!file) return sendJSON(res, { error: 'Not found' }, 404);
      await warmInfo(file);
      const info = FFMPEG ? ffInfo(file) : { duration: 0, video: null, audio: [] };
      let mode = 'direct';
      if (u.searchParams.get('client') === 'ios' && FFMPEG && info.duration > 0) {
        if (!iosDirectOk(file, info)) mode = 'hls';
      }
      return sendJSON(res, {
        id: m[1], duration: info.duration, mode, direct: `/stream/${m[1]}`, hls: `/hls/${m[1]}/index.m3u8`,
        tracks: info.audio, hasSubs: LIB.subs.has(m[1]), vcodec: info.video ? info.video.codec : '', acodec: info.audio[0] ? info.audio[0].codec : '',
      });
    }

    if ((m = p.match(/^\/subs\/([a-f0-9]{12})$/))) {
      const sub = LIB.subs.get(m[1]);
      if (!sub) { res.writeHead(404); return res.end(); }
      let txt = fs.readFileSync(sub, 'utf8');
      if (!sub.toLowerCase().endsWith('.vtt')) txt = srtToVtt(txt);
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
      return res.end(txt);
    }

    if ((m = p.match(/^\/img\/([a-f0-9]{12})\/frame([0-7])$/))) {
      const f = LIB.videoIds.has(m[1]) ? await videoFrame(m[1], +m[2]) : null;
      if (!f) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(f).pipe(res);
    }

    if ((m = p.match(/^\/img\/([a-f0-9]{12})\/(poster|backdrop|still)$/))) {
      const [, id, kind] = m;
      let file = null;
      if (kind === 'poster' && LIB.art.has(id) && !MATCH[id]) file = LIB.art.get(id); // a match you picked beats a poster file next to the movie
      else if (kind === 'poster' && LIB.videoIds.has(id)) file = await videoThumb(id);
      else if (kind === 'poster' && LIB.photoIds.has(id)) file = await photoThumb(id);
      else {
        const c = path.join(IMG, `${id}_${kind}.jpg`);
        if (fs.existsSync(c)) file = c;
      }
      if (!file) { res.writeHead(404); return res.end(); }
      let tag = null;
      try { const st = fs.statSync(file); tag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`; } catch { /* no tag */ }
      // "no-cache" = ask the app each time, but get a quick 304 when nothing changed (so a re-matched cover shows at once).
      const hdr = { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'image/jpeg', 'Cache-Control': 'public, no-cache' };
      if (tag) hdr.ETag = tag;
      if (tag && req.headers['if-none-match'] === tag) { res.writeHead(304, hdr); return res.end(); }
      res.writeHead(200, hdr);
      return fs.createReadStream(file).pipe(res);
    }

    // static UI files
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const file = path.resolve(PUBLIC, rel);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); return res.end('Not found');
    }
    return serveStatic(req, res, file);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end('Server error');
  }
});

/* ------------------------------------------------------------------ start */
scan();

// The desktop app waits on this to learn which port the server ended up on.
let resolveReady;
const ready = new Promise((r) => { resolveReady = r; });
module.exports = { ready };

let started = false;

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && !started && process.env.HOMEFLIX_PORT && cfg.port !== 0) {
    console.warn(`Port ${cfg.port} is busy, using a free one instead.`);
    cfg.port = 0;
    return listen();
  }
  if (e.code === 'EADDRINUSE') console.error(`\nPort ${cfg.port} is already in use. Change "port" in config.json, or close the other HomeFlix window.\n`);
  else console.error(e);
  process.exit(1);
});

server.requestTimeout = 0; // v3.0 uploads (fm.js) can take longer than Node's default 5 minutes
if (cfg.remote && !auth.count()) { cfg.remote = false; saveConfig(); } // never leave the door open with nobody able to log in
const bindHost = () => (cfg.remote ? '0.0.0.0' : '127.0.0.1');
let curHost = null;
function listen() {
  curHost = bindHost();
  server.listen(cfg.port, curHost, () => {
    const port = server.address().port;
    cfg.port = port;
    const url = `http://localhost:${port}`;
    if (started) { console.log(`Remote access is now ${cfg.remote ? 'ON' : 'OFF'}.`); return; }
    started = true;
    console.log(`\n${cfg.appName} is running at ${url}${cfg.remote ? ' (also reachable from other devices; login required)' : ''}`);
    if (!cfg.movieFolders.length && !cfg.tvFolders.length && !cfg.videoFolders.length) console.log('No folders set yet - open Settings (the gear icon) and add your movie / TV folders.');
    if (!cfg.tmdbApiKey) console.log('No TMDB API key set - you will get placeholder covers until you add one in Settings.');
    if (!FFMPEG) console.log('ffmpeg not found - files the browser cannot play natively (some .mkv/.avi) will not play.');
    if (cfg.openBrowser) {
      console.log('Press Ctrl+C to stop.\n');
      const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
      try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* ignore */ }
    }
    resolveReady({ port, url });
    music.scan();
    enrich();
  });
}
// Switch between "this computer only" and "other devices may log in" without restarting the app.
function applyBind() {
  if (!server.listening || curHost === bindHost()) return;
  server.close(() => listen());
  if (server.closeAllConnections) server.closeAllConnections();
}
listen();

// A server that stays on: look for new files now and then, so a movie you copy over shows up by itself.
setInterval(() => { try { scan(); music.scan(); enrich(); } catch (e) { console.warn('rescan failed: ' + e.message); } }, 20 * 60 * 1000).unref();
