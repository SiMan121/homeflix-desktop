/* HomeFlix Music (web / desktop). Self-contained: index.html calls HFMusic.render(main, query) when the Music tab is open.
   The player bar stays at the bottom while you browse, and keeps playing when you switch tabs. */
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(kid));
  return e;
};
const POST = { 'Content-Type': 'application/json', 'X-HomeFlix': '1' };
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const fmtLong = (s) => { const m = Math.round((s || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)} hr ${m % 60} min` : `${m} min`; };
const toast = (t) => (window.hfToast ? window.hfToast(t) : null);
const storeGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } };
const storeSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };

/* ------------------------------------------------------------ data */
const D = { tracks: [], albums: [], byId: new Map(), albumById: new Map(), artists: [], playlists: [], loaded: false, scanning: false, done: 0, total: 0, version: 0, artVer: 0, artInfo: new Map(), admin: false, lookupOn: true, artRun: null };
let ui = storeGet('hf_music_ui', { tab: 'albums' });
let nav = { album: null, artist: null, playlist: null };
let mainEl = null, query = '', pollT = null;

async function loadMusic() {
  try {
    const j = await (await fetch('/api/music')).json();
    D.scanning = j.scanning; D.done = j.done; D.total = j.total;
    D.admin = !!j.admin; D.lookupOn = j.lookupOn !== false; D.artRun = j.artLookup || null;
    if (j.artVersion !== D.artVer) D.artVer = j.artVersion;
    D.artInfo = new Map((j.artists || []).map((x) => [x.name.toLowerCase(), x]));
    if (j.version !== D.version || !D.loaded) {
      D.version = j.version;
      D.tracks = j.tracks || [];
      D.albums = j.albums || [];
      D.byId = new Map(D.tracks.map((t) => [t.id, t]));
      D.albumById = new Map(D.albums.map((a) => [a.id, a]));
      const by = new Map();
      for (const a of D.albums) {
        const k = a.artist.toLowerCase();
        if (!by.has(k)) by.set(k, { name: a.artist, albums: [] });
        by.get(k).albums.push(a);
      }
      D.artists = [...by.values()].sort((x, y) => x.name.localeCompare(y.name));
    }
    D.loaded = true;
  } catch { /* offline: keep what we have */ }
  try { D.playlists = (await (await fetch('/api/playlists')).json()).playlists || []; } catch { /* ignore */ }
  clearTimeout(pollT);
  if (D.scanning || (D.artRun && D.artRun.running)) pollT = setTimeout(async () => { await loadMusic(); if (mainEl && mainEl.isConnected) draw(); }, 4000);
}

const art = (albumId) => `/img/${albumId}/art?v=${D.artVer || 0}`;
const artistInfo = (name) => D.artInfo.get(String(name).toLowerCase());
const avatar = (name, cls = '') => {
  const x = artistInfo(name);
  const kids = [el('span', {}, name.slice(0, 1).toUpperCase())];
  if (x && x.photo) kids.push(el('img', { src: `/img/${x.id}/art?v=${D.artVer || 0}`, loading: 'lazy', alt: '', onerror: (e) => e.target.remove() }));
  return el('div', { class: 'm-avatar ' + cls }, ...kids);
};
async function artPost(kind, id, action) {
  try { await fetch('/api/music/art', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-HomeFlix': '1' }, body: JSON.stringify({ kind, id, action }) }); } catch { /* ignore */ }
  await loadMusic(); draw();
}
const artTools = (kind, id, skip, isOnline) => !D.admin ? null : el('div', { class: 'm-btns m-arttools' },
  isOnline ? el('span', { class: 'm-note' }, 'Picture from the internet') : null,
  skip ? el('button', { class: 'btn ghost small', onclick: () => artPost(kind, id, 'unskip') }, 'Allow auto-fill again')
       : el('button', { class: 'btn ghost small', onclick: () => artPost(kind, id, 'skip') }, kind === 'album' ? 'Don’t auto-fill this cover' : 'Don’t auto-fill this photo'),
  !skip && D.lookupOn ? el('button', { class: 'btn ghost small', onclick: () => artPost(kind, id, 'retry') }, 'Look up again') : null);
const cover = (albumId, cls = '') => el('div', { class: 'm-cover ' + cls }, el('span', {}, '♪'), el('img', { src: art(albumId), loading: 'lazy', alt: '', onerror: (e) => e.target.remove() }));

/* ------------------------------------------------------------ player */
const audio = new Audio();
audio.preload = 'auto';
const P = Object.assign({ queue: [], order: [], pos: -1, shuffle: false, repeat: 'off', vol: 1 }, storeGet('hf_music_player', {}));
let restoreAt = P.time || 0;
const cur = () => (P.pos >= 0 ? D.byId.get(P.order[P.pos]) : null);
const savePlayer = () => storeSet('hf_music_player', { queue: P.queue, order: P.order, pos: P.pos, shuffle: P.shuffle, repeat: P.repeat, vol: P.vol, time: audio.currentTime || 0 });


/* ------------------------------------------------------------ equalizer (runs in this browser only) */
const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  'Flat': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [7, 6, 5, 3, 1, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 3, 5, 6, 7],
  'Vocal': [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  'Rock': [5, 4, 2, -1, -2, -1, 2, 4, 5, 5],
  'Pop': [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  'Jazz': [3, 2, 1, 2, -2, -2, 0, 1, 2, 3],
  'Classical': [4, 3, 2, 2, -1, -1, 0, 2, 3, 4],
  'Electronic': [5, 4, 1, 0, -2, 2, 1, 2, 4, 5],
  'Hip-hop': [6, 5, 2, 3, -1, -1, 2, 0, 2, 3],
  'Loudness': [6, 4, 0, 0, -1, 0, -1, 0, 4, 1]
};
const EQ = Object.assign({ on: false, preset: 'Flat', gains: EQ_PRESETS.Flat.slice(), pre: 0 }, storeGet('hf_eq', {}));
if (!Array.isArray(EQ.gains) || EQ.gains.length !== EQ_BANDS.length) EQ.gains = EQ_PRESETS.Flat.slice();
let eqCtx = null, eqFilters = [], eqPre = null;
const saveEq = () => storeSet('hf_eq', { on: EQ.on, preset: EQ.preset, gains: EQ.gains, pre: EQ.pre });
function eqGraph() { // built only once the equalizer is first switched on: after that the audio always flows through it
  if (eqCtx) return true;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  try {
    eqCtx = new AC();
    const src = eqCtx.createMediaElementSource(audio);
    eqPre = eqCtx.createGain();
    eqFilters = EQ_BANDS.map((f, i) => { const b = eqCtx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.1; return b; });
    let node = src; node.connect(eqPre); node = eqPre;
    for (const b of eqFilters) { node.connect(b); node = b; }
    node.connect(eqCtx.destination);
    return true;
  } catch { eqCtx = null; return false; }
}
function eqApply() {
  if (!EQ.on && !eqCtx) return;
  if (!eqGraph()) { EQ.on = false; return; }
  const k = EQ.on ? 1 : 0;
  eqFilters.forEach((b, i) => { b.gain.value = EQ.gains[i] * k; });
  eqPre.gain.value = Math.pow(10, (EQ.on ? EQ.pre : 0) / 20);
  if (eqCtx.state === 'suspended') eqCtx.resume().catch(() => {});
}
audio.addEventListener('play', () => { if (eqCtx && eqCtx.state === 'suspended') eqCtx.resume().catch(() => {}); });
function openEq() {
  const old = $('#meq');
  if (old) { old.remove(); return; }
  const sliders = [];
  const sel = el('select', { onchange: () => { const p = sel.value; if (EQ_PRESETS[p]) { EQ.preset = p; EQ.gains = EQ_PRESETS[p].slice(); EQ.pre = 0; sync(); change(); } } },
    ...Object.keys(EQ_PRESETS).map((p) => el('option', { value: p }, p)), el('option', { value: 'Custom' }, 'Custom'));
  const onBtn = el('button', { class: 'btn small', onclick: () => { EQ.on = !EQ.on; change(); sync(); } });
  const preSl = el('input', { type: 'range', min: -12, max: 12, step: 0.5, oninput: (e) => { EQ.pre = +e.target.value; EQ.preset = 'Custom'; sel.value = 'Custom'; change(); preLbl.textContent = (EQ.pre > 0 ? '+' : '') + EQ.pre + ' dB'; } });
  const preLbl = el('span', {});
  const cols = EQ_BANDS.map((f, i) => {
    const r = el('input', { type: 'range', min: -12, max: 12, step: 0.5, orient: 'vertical', class: 'm-eqs',
      oninput: (e) => { EQ.gains[i] = +e.target.value; EQ.preset = 'Custom'; sel.value = 'Custom'; val.textContent = (EQ.gains[i] > 0 ? '+' : '') + EQ.gains[i]; change(); } });
    const val = el('span', { class: 'm-eqv' });
    sliders.push([r, val]);
    return el('div', { class: 'm-eqc' }, val, r, el('span', { class: 'm-eqf' }, f >= 1000 ? (f / 1000) + 'k' : f));
  });
  function sync() {
    sel.value = EQ_PRESETS[EQ.preset] ? EQ.preset : 'Custom';
    onBtn.textContent = EQ.on ? 'Equalizer: On' : 'Equalizer: Off';
    onBtn.classList.toggle('primary', EQ.on);
    sliders.forEach(([r, v], i) => { r.value = EQ.gains[i]; v.textContent = (EQ.gains[i] > 0 ? '+' : '') + EQ.gains[i]; });
    preSl.value = EQ.pre; preLbl.textContent = (EQ.pre > 0 ? '+' : '') + EQ.pre + ' dB';
    $('#meqbtn') && $('#meqbtn').classList.toggle('on', EQ.on);
  }
  function change() { saveEq(); if (!EQ.on && !eqCtx) { /* nothing to change yet */ } else eqApply(); }
  const box = el('div', { id: 'meq' },
    el('div', { class: 'm-qh' }, 'Equalizer', el('button', { onclick: () => box.remove() }, '✕')),
    el('div', { class: 'm-eqtop' }, onBtn, sel, el('button', { class: 'btn small', onclick: () => { EQ.preset = 'Flat'; EQ.gains = EQ_PRESETS.Flat.slice(); EQ.pre = 0; sync(); change(); } }, 'Reset')),
    el('div', { class: 'm-eqrow' }, ...cols),
    el('div', { class: 'm-eqpre' }, 'Volume trim ', preSl, preLbl),
    el('div', { class: 'm-eqnote' }, 'Applies to music played in this browser only. If it sounds distorted, lower the Volume trim.'));
  document.body.append(box);
  sync();
}
if (EQ.on) { /* the browser only lets audio start after a click, so the graph is rebuilt on the first play */ audio.addEventListener('play', () => eqApply(), { once: true }); }

function reorder(keepId) {
  P.order = P.queue.slice();
  if (P.shuffle) {
    for (let i = P.order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [P.order[i], P.order[j]] = [P.order[j], P.order[i]]; }
    if (keepId) { const k = P.order.indexOf(keepId); if (k > 0) { [P.order[0], P.order[k]] = [P.order[k], P.order[0]]; } }
  }
  P.pos = keepId ? P.order.indexOf(keepId) : 0;
}

function playIds(ids, startId, shuffle) {
  ids = ids.filter((id) => D.byId.has(id));
  if (!ids.length) return;
  P.queue = ids.slice();
  if (shuffle != null) P.shuffle = !!shuffle;
  reorder(startId || null);
  load(true);
}
function load(autoplay) {
  const t = cur();
  if (!t) { drawBar(); return; }
  if (window.HFPauseVideo) window.HFPauseVideo();
  audio.src = `/audio/${t.id}`;
  if (restoreAt && !autoplay) { const at = restoreAt; audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = at; } catch { /* ignore */ } }, { once: true }); }
  restoreAt = 0;
  if (autoplay) audio.play().catch(() => {});
  setSession(t);
  drawBar();
  savePlayer();
  if (mainEl && mainEl.isConnected) markNow();
}
function next(auto) {
  if (!P.order.length) return;
  if (auto && P.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  if (P.pos + 1 < P.order.length) P.pos++;
  else if (P.repeat === 'all') { if (P.shuffle) reorder(); P.pos = 0; }
  else { if (auto) audio.pause(); return; } // end of the queue
  load(true);
}
function prev() {
  if (audio.currentTime > 3 || P.pos <= 0) { audio.currentTime = 0; return; }
  P.pos--; load(true);
}
const toggle = () => { if (!cur()) return; if (audio.paused) audio.play().catch(() => {}); else audio.pause(); };
function addNext(id) {
  if (!P.queue.length) return playIds([id]);
  const here = P.order[P.pos];
  P.queue.splice(P.queue.indexOf(here) + 1, 0, id);
  P.order.splice(P.pos + 1, 0, id);
  drawBar(); savePlayer(); toast('Playing next');
}
function addQueue(id) {
  if (!P.queue.length) return playIds([id]);
  P.queue.push(id); P.order.push(id);
  drawBar(); savePlayer(); toast('Added to the queue');
}

audio.addEventListener('ended', () => next(true));
audio.addEventListener('play', () => { drawBar(); if (mainEl && mainEl.isConnected) markNow(); });
audio.addEventListener('pause', () => { drawBar(); savePlayer(); });
audio.addEventListener('timeupdate', () => {
  const seek = $('#mseek'); const t = cur();
  if (seek && !seek.dataset.drag && t) { seek.max = audio.duration && isFinite(audio.duration) ? audio.duration : t.duration || 0; seek.value = audio.currentTime; }
  const te = $('#mtime'); if (te && t) te.textContent = `${fmt(audio.currentTime)} / ${fmt(audio.duration && isFinite(audio.duration) ? audio.duration : t.duration)}`;
  if (Math.floor(audio.currentTime) % 5 === 0) savePlayer();
});
audio.addEventListener('error', () => { if (cur()) { toast('Could not play “' + cur().title + '”. Skipping.'); setTimeout(() => next(true), 800); } });

function setSession(t) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album, artwork: [{ src: location.origin + art(t.albumId), sizes: '512x512', type: 'image/jpeg' }] });
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
    navigator.mediaSession.setActionHandler('previoustrack', prev);
    navigator.mediaSession.setActionHandler('nexttrack', () => next(false));
    navigator.mediaSession.setActionHandler('seekto', (d) => { if (d.seekTime != null) audio.currentTime = d.seekTime; });
  } catch { /* not supported */ }
}

/* ------------------------------------------------------------ bar at the bottom */
let bar = null;
function ensureBar() {
  if (bar) return bar;
  bar = el('div', { id: 'mbar', class: 'hidden' });
  document.body.append(bar);
  return bar;
}
function drawBar() {
  const t = cur();
  ensureBar();
  bar.classList.toggle('hidden', !t);
  document.body.classList.toggle('hasbar', !!t);
  if (!t) return;
  const seekWas = $('#mseek');
  const val = seekWas ? seekWas.value : 0;
  bar.replaceChildren(
    cover(t.albumId, 'sm'),
    el('div', { class: 'm-now' }, el('div', { class: 'm-nt' }, t.title), el('div', { class: 'm-na' }, `${t.artist} · ${t.album}`)),
    el('div', { class: 'm-ctl' },
      el('button', { title: 'Shuffle', class: P.shuffle ? 'on' : '', onclick: () => { P.shuffle = !P.shuffle; const id = P.order[P.pos]; reorder(id); drawBar(); savePlayer(); } }, '🔀'),
      el('button', { title: 'Previous', onclick: prev }, '⏮'),
      el('button', { title: 'Play / pause', class: 'big', onclick: toggle }, audio.paused ? '▶' : '⏸'),
      el('button', { title: 'Next', onclick: () => next(false) }, '⏭'),
      el('button', { title: 'Repeat: ' + P.repeat, class: P.repeat !== 'off' ? 'on' : '', onclick: () => { P.repeat = P.repeat === 'off' ? 'all' : P.repeat === 'all' ? 'one' : 'off'; drawBar(); savePlayer(); } }, P.repeat === 'one' ? '🔂' : '🔁')),
    el('div', { class: 'm-seekwrap' },
      el('input', { id: 'mseek', type: 'range', min: 0, max: t.duration || 0, step: 0.5, value: val || audio.currentTime || 0,
        oninput: (e) => { e.target.dataset.drag = '1'; }, onchange: (e) => { audio.currentTime = +e.target.value; delete e.target.dataset.drag; } }),
      el('span', { id: 'mtime' }, `${fmt(audio.currentTime)} / ${fmt(t.duration)}`)),
    el('input', { type: 'range', class: 'm-vol', min: 0, max: 1, step: 0.02, value: P.vol, title: 'Volume', oninput: (e) => { P.vol = +e.target.value; audio.volume = P.vol; savePlayer(); } }),
    el('button', { title: 'Equalizer', id: 'meqbtn', class: EQ.on ? 'on' : '', onclick: openEq }, '🎚'),
    el('button', { title: 'Queue', onclick: toggleQueue }, '☰'));
  audio.volume = P.vol;
}
function toggleQueue() {
  const old = $('#mqueue');
  if (old) { old.remove(); return; }
  const q = el('div', { id: 'mqueue' }, el('div', { class: 'm-qh' }, 'Up next', el('button', { onclick: () => q.remove() }, '✕')),
    ...P.order.map((id, i) => {
      const t = D.byId.get(id); if (!t) return null;
      return el('div', { class: 'm-qrow' + (i === P.pos ? ' now' : ''), onclick: () => { P.pos = i; load(true); q.remove(); toggleQueue(); } },
        el('span', {}, (i === P.pos ? '▶ ' : '') + t.title), el('small', {}, t.artist));
    }));
  document.body.append(q);
  const now = q.querySelector('.now'); if (now) now.scrollIntoView({ block: 'center' });
}
function markNow() {
  const id = cur() && cur().id;
  mainEl.querySelectorAll('.m-row').forEach((r) => r.classList.toggle('now', r.dataset.id === id && !audio.paused));
}

/* ------------------------------------------------------------ playlists */
async function plPost(body) {
  const r = await fetch('/api/playlists', { method: 'POST', headers: POST, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { toast(j.error || 'Something went wrong'); throw new Error(j.error); }
  D.playlists = j.playlists || D.playlists;
  return j;
}
function addToPlaylist(trackIds, anchor) {
  document.querySelectorAll('.m-pop').forEach((x) => x.remove());
  const pop = el('div', { class: 'm-pop' }, el('div', { class: 'm-ph' }, 'Add to playlist'),
    ...D.playlists.map((p) => el('button', { onclick: async () => { pop.remove(); await plPost({ action: 'add', id: p.id, trackIds }); toast(`Added to “${p.name}”`); } }, p.name)),
    el('button', { class: 'new', onclick: async () => {
      const name = prompt('Name for the new playlist:'); pop.remove();
      if (name && name.trim()) { await plPost({ action: 'create', name: name.trim(), trackIds }); toast('Playlist created'); if (mainEl && mainEl.isConnected) draw(); }
    } }, '＋ New playlist…'));
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.min(r.left, innerWidth - 240) + 'px';
  pop.style.top = Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 90) + 'px';
  setTimeout(() => document.addEventListener('click', function off(e) { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('click', off); } }), 0);
}

/* ------------------------------------------------------------ screens */
const match = (t, q) => !q || (t.title + ' ' + t.artist + ' ' + t.album).toLowerCase().includes(q);

function trackRow(t, list, i, opts = {}) {
  const isNow = cur() && cur().id === t.id && !audio.paused;
  return el('div', { class: 'm-row' + (isNow ? ' now' : ''), 'data-id': t.id, ondblclick: () => playIds(list.map((x) => x.id), t.id, false) },
    el('button', { class: 'm-num', title: 'Play', onclick: () => playIds(list.map((x) => x.id), t.id, false) }, el('span', { class: 'n' }, opts.number ? (t.track || i + 1) : i + 1), el('span', { class: 'p' }, '▶')),
    el('div', { class: 'm-t' }, el('div', {}, t.title), opts.noArtist ? null : el('small', {}, `${t.artist} · ${t.album}`)),
    el('span', { class: 'm-d' }, fmt(t.duration)),
    el('button', { class: 'm-more', title: 'Play next', onclick: () => addNext(t.id) }, '⤵'),
    el('button', { class: 'm-more', title: 'Add to queue', onclick: () => addQueue(t.id) }, '＋'),
    el('button', { class: 'm-more', title: 'Add to playlist', onclick: (e) => { e.stopPropagation(); addToPlaylist([t.id], e.currentTarget); } }, '♫'),
    opts.remove ? el('button', { class: 'm-more', title: 'Remove from this playlist', onclick: opts.remove }, '✕') : null);
}
const playBtns = (ids) => el('div', { class: 'm-btns' },
  el('button', { class: 'btn primary', onclick: () => playIds(ids, null, false) }, '▶ Play'),
  el('button', { class: 'btn ghost', onclick: () => playIds(ids, null, true) }, '🔀 Shuffle'));

function albumCard(a) {
  return el('div', { class: 'm-card', tabindex: 0, onclick: () => { nav = { album: a.id }; draw(); }, onkeydown: (e) => { if (e.key === 'Enter') { nav = { album: a.id }; draw(); } } },
    cover(a.id), el('div', { class: 'm-ct' }, a.title), el('div', { class: 'm-ca' }, a.artist + (a.year ? ' · ' + a.year : '')));
}

function albumView(a) {
  const ts = a.trackIds.map((id) => D.byId.get(id)).filter(Boolean);
  const multiDisc = new Set(ts.map((t) => t.disc)).size > 1;
  return el('div', {},
    el('button', { class: 'm-back', onclick: () => { nav = {}; draw(); } }, '← Back'),
    el('div', { class: 'm-head' }, cover(a.id, 'lg'),
      el('div', {}, el('h1', {}, a.title),
        el('div', { class: 'm-sub' }, el('a', { href: '#', onclick: (e) => { e.preventDefault(); nav = { artist: a.artist }; draw(); } }, a.artist), `${a.year ? ' · ' + a.year : ''} · ${ts.length} songs · ${fmtLong(a.duration)}`),
        playBtns(a.trackIds), artTools('album', a.id, a.skipArt, a.art === 'online'))),
    el('div', { class: 'm-list' }, ...ts.map((t, i) => [multiDisc && (i === 0 || ts[i - 1].disc !== t.disc) ? el('div', { class: 'm-disc' }, 'Disc ' + t.disc) : null, trackRow(t, ts, i, { number: true, noArtist: new Set(ts.map((x) => x.artist)).size === 1 })])));
}
function artistView(name) {
  const ar = D.artists.find((x) => x.name === name);
  if (!ar) { nav = {}; return albumsGrid(''); }
  const ids = ar.albums.flatMap((a) => a.trackIds);
  return el('div', {}, el('button', { class: 'm-back', onclick: () => { nav = {}; draw(); } }, '← Back'),
    el('div', { class: 'm-head' }, avatar(name), el('div', {}, el('h1', {}, name), el('div', { class: 'm-sub' }, `${ar.albums.length} albums · ${ids.length} songs`), playBtns(ids), (() => { const x = artistInfo(name); return x ? artTools('artist', x.id, x.skipArt, !!x.photo && !x.local) : null; })())),
    el('div', { class: 'm-grid' }, ...ar.albums.map(albumCard)));
}
function playlistView(id) {
  const p = D.playlists.find((x) => x.id === id);
  if (!p) { nav = {}; return playlistsList(); }
  const ts = p.trackIds.map((i) => D.byId.get(i)).filter(Boolean);
  return el('div', {}, el('button', { class: 'm-back', onclick: () => { nav = {}; draw(); } }, '← Back'),
    el('div', { class: 'm-head' }, el('div', { class: 'm-avatar' }, '♫'),
      el('div', {}, el('h1', {}, p.name), el('div', { class: 'm-sub' }, `${ts.length} songs`), playBtns(p.trackIds),
        el('div', { class: 'm-btns' },
          el('button', { class: 'btn ghost small', onclick: async () => { const n = prompt('Rename playlist:', p.name); if (n && n.trim()) { await plPost({ action: 'rename', id: p.id, name: n.trim() }); draw(); } } }, 'Rename'),
          el('button', { class: 'btn ghost small', onclick: async () => { if (confirm(`Delete the playlist “${p.name}”? Your songs are not deleted.`)) { await plPost({ action: 'delete', id: p.id }); nav = {}; draw(); } } }, 'Delete')))),
    ts.length ? el('div', { class: 'm-list' }, ...ts.map((t, i) => trackRow(t, ts, i, { remove: async () => { await plPost({ action: 'remove', id: p.id, trackIds: [t.id] }); draw(); } })))
      : el('div', { class: 'fempty', style: 'padding:20px' }, 'Empty. Use the ♫ button next to any song to add it here.'));
}
function playlistsList() {
  return el('div', {},
    el('div', { class: 'm-btns' }, el('button', { class: 'btn primary', onclick: async () => { const n = prompt('Name for the new playlist:'); if (n && n.trim()) { await plPost({ action: 'create', name: n.trim() }); draw(); } } }, '＋ New playlist')),
    D.playlists.length ? el('div', { class: 'm-grid' }, ...D.playlists.map((p) => el('div', { class: 'm-card', tabindex: 0, onclick: () => { nav = { playlist: p.id }; draw(); } },
      el('div', { class: 'm-cover'}, el('span', {}, '♫')), el('div', { class: 'm-ct' }, p.name), el('div', { class: 'm-ca' }, p.trackIds.length + ' songs'))))
      : el('div', { class: 'fempty', style: 'padding:20px' }, 'No playlists yet.'));
}
function albumsGrid(q) {
  const list = D.albums.filter((a) => !q || (a.title + ' ' + a.artist).toLowerCase().includes(q));
  return list.length ? el('div', { class: 'm-grid' }, ...list.map(albumCard)) : el('div', { class: 'fempty', style: 'padding:20px' }, 'No albums match.');
}
function artistsList(q) {
  const list = D.artists.filter((a) => !q || a.name.toLowerCase().includes(q));
  return el('div', { class: 'm-grid artists' }, ...list.map((a) => el('div', { class: 'm-card', tabindex: 0, onclick: () => { nav = { artist: a.name }; draw(); } },
    avatar(a.name, 'big'), el('div', { class: 'm-ct' }, a.name), el('div', { class: 'm-ca' }, a.albums.length + (a.albums.length === 1 ? ' album' : ' albums')))));
}
function songsList(q) {
  const list = D.tracks.filter((t) => match(t, q)).sort((x, y) => x.title.localeCompare(y.title));
  if (!list.length) return el('div', { class: 'fempty', style: 'padding:20px' }, 'No songs match.');
  const shown = list.slice(0, 400);
  return el('div', {}, el('div', { class: 'm-btns' }, el('button', { class: 'btn primary', onclick: () => playIds(list.map((t) => t.id), null, true) }, '🔀 Shuffle all ' + list.length)),
    el('div', { class: 'm-list' }, ...shown.map((t, i) => trackRow(t, list, i))),
    list.length > shown.length ? el('div', { class: 'fempty', style: 'padding:14px' }, `Showing the first ${shown.length}. Search to narrow it down.`) : null);
}

function draw() {
  if (!mainEl) return;
  mainEl.replaceChildren();
  const q = query;
  if (!D.loaded) { mainEl.append(el('div', { class: 'empty' }, el('p', {}, 'Loading your music…'))); return; }
  if (!D.tracks.length) {
    mainEl.append(el('div', { class: 'empty' }, el('h1', {}, D.scanning ? 'Looking for songs…' : 'No music yet'),
      el('p', {}, D.scanning ? `${D.done} of ${D.total} files read. The first time takes a while for a big collection.` : 'Open Settings (⚙) on the computer, add a Music folder, and click Save & scan.')));
    return;
  }
  const wrap = el('div', { class: 'music' });
  if (nav.album) wrap.append(albumView(D.albumById.get(nav.album) || (nav = {}, D.albums[0])));
  else if (nav.artist) wrap.append(artistView(nav.artist));
  else if (nav.playlist) wrap.append(playlistView(nav.playlist));
  else {
    const tabs = [['albums', 'Albums'], ['artists', 'Artists'], ['songs', 'Songs'], ['playlists', 'Playlists']];
    wrap.append(el('div', { class: 'm-tabs' }, ...tabs.map(([k, label]) => el('button', { class: ui.tab === k ? 'active' : '', onclick: () => { ui.tab = k; storeSet('hf_music_ui', ui); draw(); } }, label)),
      el('span', { class: 'm-tools' },
        el('button', { onclick: openEq }, '🎚 Equalizer'),
        window.HFWishlist ? el('button', { onclick: () => HFWishlist.open('album') }, '♡ Wishlist') : null),
      D.scanning ? el('span', { class: 'm-scan' }, `Reading songs… ${D.done}/${D.total}`) : (D.artRun && D.artRun.running ? el('span', { class: 'm-scan' }, `Finding pictures… ${D.artRun.done}/${D.artRun.total}`) : null)));
    wrap.append(ui.tab === 'albums' ? albumsGrid(q) : ui.tab === 'artists' ? artistsList(q) : ui.tab === 'songs' ? songsList(q) : playlistsList());
  }
  mainEl.append(wrap);
  markNow();
}

let lastLoad = 0;
async function render(main, q) {
  mainEl = main; query = q || '';
  if (!D.loaded) { draw(); await loadMusic(); lastLoad = Date.now(); }
  else if (Date.now() - lastLoad > 30000) { lastLoad = Date.now(); loadMusic().then(() => { if (mainEl === main && main.isConnected) draw(); }); }
  draw();
}

/* restore the last queue after a page reload (paused) */
(async () => {
  if (!P.queue.length) return;
  await loadMusic();
  P.queue = P.queue.filter((id) => D.byId.has(id));
  P.order = P.order.filter((id) => D.byId.has(id));
  if (!P.order.length || P.pos < 0 || P.pos >= P.order.length) { P.queue = []; P.order = []; P.pos = -1; return; }
  load(false);
})();

window.HFMusic = { render, pause: () => audio.pause(), isPlaying: () => !audio.paused, ready: () => loadMusic() };

const css = `
body.hasbar{padding-bottom:84px}
#meq{position:fixed;right:16px;bottom:94px;z-index:75;width:min(520px,94vw);background:var(--panel);border:1px solid var(--panel2);border-radius:14px;padding:10px 14px 14px;box-shadow:0 12px 40px #000c}
.m-eqtop{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:4px 0 10px}.m-eqtop select{padding:7px 10px;border-radius:8px;background:var(--bg);color:var(--text);border:1px solid var(--panel2)}
.m-eqrow{display:flex;justify-content:space-between;gap:2px;height:170px}
.m-eqc{display:flex;flex-direction:column;align-items:center;gap:4px;flex:1}
.m-eqs{writing-mode:vertical-lr;direction:rtl;flex:1;width:22px;accent-color:var(--accent2)}
.m-eqv{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums;height:14px}.m-eqf{font-size:11px;color:var(--muted)}
.m-eqpre{display:flex;align-items:center;gap:10px;margin-top:10px;color:var(--muted);font-size:13px}.m-eqpre input{flex:1;accent-color:var(--accent2)}
.m-eqnote{margin-top:8px;color:var(--muted);font-size:12px}
#mbar{position:fixed;left:0;right:0;bottom:0;z-index:60;display:flex;align-items:center;gap:14px;padding:10px 18px;background:#12121a;border-top:1px solid #2a2a38;box-shadow:0 -8px 30px #000a}
#mbar.hidden{display:none}
#mbar button{color:var(--muted);font-size:18px;padding:6px 8px;border-radius:8px}
#mbar button:hover{color:var(--text);background:var(--panel2)}
#mbar button.on{color:var(--accent2)}
#mbar button.big{font-size:22px;color:var(--text);background:var(--panel2);width:44px;height:44px;border-radius:50%}
.m-now{min-width:0;width:230px;flex:0 0 230px}
.m-nt{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-na{color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-ctl{display:flex;align-items:center;gap:2px}
.m-seekwrap{flex:1;display:flex;align-items:center;gap:10px;min-width:120px}
.m-seekwrap input{flex:1;accent-color:var(--accent2)}
#mtime{color:var(--muted);font-size:12.5px;white-space:nowrap;font-variant-numeric:tabular-nums}
.m-vol{width:90px;accent-color:var(--accent2)}
.m-cover{position:relative;aspect-ratio:1;border-radius:8px;background:linear-gradient(135deg,#2a2a44,#1a1a2a);display:flex;align-items:center;justify-content:center;color:#55556f;font-size:42px;overflow:hidden}
.m-cover img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.m-cover.sm{width:52px;flex:0 0 52px;font-size:22px;border-radius:6px}
.m-cover.lg{width:220px;flex:0 0 220px;font-size:70px;border-radius:12px;box-shadow:0 12px 40px #0009}
.music{padding:92px 4vw 40px}
.m-tabs{display:flex;gap:6px;align-items:center;margin-bottom:18px;flex-wrap:wrap}
.m-tabs button{padding:8px 16px;border-radius:20px;background:var(--panel2);color:var(--muted);font-weight:600}
.m-tabs button.active{background:var(--text);color:#111}
.m-tools{margin-left:auto;display:flex;gap:6px}.m-scan{margin-left:12px;color:var(--muted);font-size:13px}
.m-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:20px}
.m-card{cursor:pointer;outline:none}
.m-card:hover .m-cover,.m-card:focus .m-cover{outline:2px solid var(--text)}
.m-ct{margin-top:8px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-ca{color:var(--muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-avatar{width:120px;height:120px;border-radius:50%;background:linear-gradient(135deg,#444469,#23233a);display:flex;align-items:center;justify-content:center;font-size:48px;font-weight:800;flex:0 0 120px;color:#cfcfe8}
.m-avatar{position:relative;overflow:hidden}.m-avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.m-note{font-size:12px;color:#9a9ab5;align-self:center}.m-arttools{margin-top:10px}
.m-avatar.big{width:100%;height:auto;aspect-ratio:1;font-size:56px}
.artists .m-card{text-align:center}
.m-head{display:flex;gap:26px;align-items:flex-end;margin:10px 0 24px;flex-wrap:wrap}
.m-head h1{margin:0 0 6px;font-size:34px}
.m-sub{color:var(--muted);margin-bottom:14px}.m-sub a{color:var(--text)}
.m-btns{display:flex;gap:10px;margin:0 0 14px;flex-wrap:wrap}
.m-back{color:var(--muted);margin-bottom:6px;font-size:15px}
.m-back:hover{color:var(--text)}
.m-list{display:flex;flex-direction:column}
.m-disc{padding:14px 10px 4px;color:var(--muted);font-weight:700;font-size:13px;text-transform:uppercase;letter-spacing:.06em}
.m-row{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:8px}
.m-row:hover{background:var(--panel2)}
.m-row.now .m-t>div{color:var(--accent2)}
.m-num{width:34px;text-align:center;color:var(--muted)}.m-num .p{display:none;color:var(--text)}
.m-row:hover .m-num .n{display:none}.m-row:hover .m-num .p{display:inline}
.m-t{flex:1;min-width:0}.m-t>div{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-t small{color:var(--muted);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-d{color:var(--muted);font-variant-numeric:tabular-nums;font-size:14px}
.m-more{color:var(--muted);opacity:.0;padding:4px 7px;border-radius:6px}
.m-row:hover .m-more{opacity:1}.m-more:hover{color:var(--text);background:#2d2d3c}
.m-pop{position:fixed;z-index:120;width:230px;max-height:50vh;overflow:auto;background:#1b1b25;border:1px solid #44445a;border-radius:12px;padding:6px;box-shadow:0 12px 40px #000c}
.m-pop button{display:block;width:100%;text-align:left;padding:9px 10px;border-radius:8px;color:#e8e8f0}
.m-pop button:hover{background:#2b2b3b}.m-pop .new{color:var(--accent2)}
.m-ph{padding:6px 10px;font-weight:700}
#mqueue{position:fixed;right:16px;bottom:94px;width:min(380px,92vw);max-height:60vh;overflow:auto;z-index:70;background:#1b1b25;border:1px solid #44445a;border-radius:14px;padding:8px;box-shadow:0 12px 40px #000c}
.m-qh{display:flex;justify-content:space-between;align-items:center;padding:6px 10px;font-weight:700}
.m-qrow{padding:8px 10px;border-radius:8px;cursor:pointer;display:flex;flex-direction:column}
.m-qrow:hover{background:#2b2b3b}.m-qrow.now span{color:var(--accent2);font-weight:700}.m-qrow small{color:var(--muted)}
@media (max-width:760px){
  #mbar{flex-wrap:wrap;gap:8px;padding:8px 12px}.m-now{width:auto;flex:1}.m-seekwrap{order:5;flex:1 0 100%}.m-vol{display:none}
  body.hasbar{padding-bottom:130px}.m-cover.lg{width:150px;flex-basis:150px}.m-grid{grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:14px}
}`;
document.head.append(el('style', {}, css));
})();
