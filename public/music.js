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
const D = { tracks: [], albums: [], byId: new Map(), albumById: new Map(), artists: [], playlists: [], lists: [], loaded: false, scanning: false, done: 0, total: 0, version: 0, artVer: 0, artInfo: new Map(), admin: false, lookupOn: true, artRun: null };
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
  try { D.lists = (await (await fetch('/api/albumlists')).json()).lists || []; } catch { /* ignore */ }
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
// Two players take turns: while one plays, the other already holds the next song, so it can start without a gap.
const mkAudio = () => { const a = new Audio(); a.preload = 'auto'; return a; };
let audio = mkAudio(), spare = mkAudio();
let readyId = null;   // the song waiting in `spare`
let swapT = null;     // timer that starts it right as the current song ends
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
    eqPre = eqCtx.createGain();
    eqFilters = EQ_BANDS.map((f, i) => { const b = eqCtx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.1; return b; });
    for (const a of [audio, spare]) eqCtx.createMediaElementSource(a).connect(eqPre);
    let node = eqPre;
    for (const b of eqFilters) { node.connect(b); node = b; }
    node.connect(eqCtx.destination);
    return true;
  } catch { eqCtx = null; return false; }
}
function eqApply(always) {
  if (!EQ.on && !eqCtx && !always) return;
  if (!eqGraph()) { EQ.on = false; return; }
  const k = EQ.on ? 1 : 0;
  eqFilters.forEach((b, i) => { b.gain.value = EQ.gains[i] * k; });
  eqPre.gain.value = Math.pow(10, (EQ.on ? EQ.pre : 0) / 20);
  if (eqCtx.state === 'suspended') eqCtx.resume().catch(() => {});
}
for (const a of [audio, spare]) a.addEventListener('play', () => { if (eqCtx && eqCtx.state === 'suspended') eqCtx.resume().catch(() => {}); });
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
// On a computer both players always go through one mixer, so songs can follow each other without a gap. Phones' browsers
// stop such a mixer when the screen locks, so there it is only used when the equalizer is on.
const MIXER = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
// (the browser only lets audio start after a click, so this is set up on the first play)
if (EQ.on || MIXER) audio.addEventListener('play', () => eqApply(true), { once: true });
document.addEventListener('click', () => { if (eqCtx && eqCtx.state === 'suspended') eqCtx.resume().catch(() => {}); });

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
  cancelSwap();
  if (!spare.paused) spare.pause();
  if (autoplay && readyId === t.id && spare.readyState >= 3) { // it was waiting already: start it at once
    const old = audio;
    old.pause();
    startSpare();
    return;
  }
  dropSpare();
  audio.src = `/audio/${t.id}`;
  if (restoreAt && !autoplay) { const at = restoreAt; audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = at; } catch { /* ignore */ } }, { once: true }); }
  restoreAt = 0;
  if (autoplay) audio.play().catch(() => {});
  nowPlaying(t);
}
function nowPlaying(t) {
  setSession(t);
  drawBar();
  savePlayer();
  if (mainEl && mainEl.isConnected) markNow();
}

/* ---- songs flow into each other: the next one is fetched early and started exactly when this one ends ---- */
// Seconds between telling a waiting player to start and hearing it. Through the mixer it is next to nothing (measured);
// without it the browser first has to open a new sound output.
const swapLead = () => (eqCtx && eqCtx.state === 'running' ? 0.002 : 0.03);
function nextPos() { // where the player goes when this song ends by itself (-1: it stops, or it is not known yet)
  if (P.pos < 0) return -1;
  if (P.repeat === 'one') return P.pos;
  if (P.pos + 1 < P.order.length) return P.pos + 1;
  return P.repeat === 'all' && !P.shuffle && P.order.length ? 0 : -1;
}
function dropSpare() { if (readyId) { readyId = null; spare.pause(); spare.removeAttribute('src'); spare.load(); } }
function cancelSwap() { clearTimeout(swapT); swapT = null; }
let toldServer = '';
function prepareNext() {
  if (!cur() || !audio.src) return;
  // ask the server to read the next songs into memory now, so a drive that goes to sleep again does not matter
  const soon = P.repeat === 'one' ? [] : P.order.slice(P.pos + 1, P.pos + 3);
  if (P.repeat === 'all' && !P.shuffle && soon.length < 2) soon.push(...P.order.slice(0, 2 - soon.length));
  if (soon.length && soon.join() !== toldServer) {
    toldServer = soon.join();
    fetch('/api/music/ready', { method: 'POST', headers: POST, body: JSON.stringify({ ids: soon }) }).catch(() => { toldServer = ''; });
  }
  const p = nextPos();
  const id = p >= 0 ? P.order[p] : null;
  if (id === readyId) return;
  cancelSwap();
  dropSpare();
  if (!id || !spare.paused) return; // the previous song is still sounding its last moment: tried again shortly
  readyId = id;
  spare.src = `/audio/${id}`;
  spare.load();
}
function startSpare() {
  const old = audio;
  audio = spare; spare = old; readyId = null; toldServer = '';
  audio.volume = P.vol;
  audio.play().catch(() => {});
  nowPlaying(cur());
}
function planSwap() {
  if (swapT || audio.paused || !readyId || spare.readyState < 3 || !isFinite(audio.duration)) return;
  const left = audio.duration - audio.currentTime;
  if (left > 1.2 || left <= 0) return;
  swapT = setTimeout(() => {
    swapT = null;
    const p = nextPos();
    if (audio.paused || audio.seeking || p < 0 || P.order[p] !== readyId || audio.duration - audio.currentTime > 0.5) return;
    P.pos = p;
    startSpare();
  }, Math.max(0, (left - swapLead()) * 1000));
}

function next(auto) {
  if (!P.order.length) return;
  if (auto && P.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); return; }
  if (P.pos + 1 < P.order.length) P.pos++;
  else if (P.repeat === 'all') { if (P.shuffle) reorder(); P.pos = 0; }
  else { if (auto) { audio.pause(); drawBar(); savePlayer(); if (mainEl && mainEl.isConnected) markNow(); } return; } // end of the queue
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

// both players report here; only the one you are hearing counts
const on = (name, fn) => { for (const a of [audio, spare]) a.addEventListener(name, () => { if (a === audio) fn(); }); };
on('ended', () => { cancelSwap(); next(true); });
on('play', () => { drawBar(); if (mainEl && mainEl.isConnected) markNow(); });
on('playing', () => prepareNext());
on('pause', () => { cancelSwap(); if (audio.ended) return; drawBar(); savePlayer(); });
on('seeking', cancelSwap);
on('timeupdate', () => {
  if (!audio.paused) { prepareNext(); planSwap(); }
  const seek = $('#mseek'); const t = cur();
  if (seek && !seek.dataset.drag && t) { seek.max = audio.duration && isFinite(audio.duration) ? audio.duration : t.duration || 0; seek.value = audio.currentTime; }
  const te = $('#mtime'); if (te && t) te.textContent = `${fmt(audio.currentTime)} / ${fmt(audio.duration && isFinite(audio.duration) ? audio.duration : t.duration)}`;
  if (Math.floor(audio.currentTime) % 5 === 0) savePlayer();
});
on('error', () => { if (cur() && audio.getAttribute('src')) { toast('Could not play “' + cur().title + '”. Skipping.'); setTimeout(() => next(true), 800); } });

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

/* ------------------------------------------------------------ album lists: your own rows of albums, in your own order */
let listChain = Promise.resolve(), listPending = 0;
function listPost(body) { // one at a time and in order; only the last answer is shown, so quick clicks don't jump back
  listPending++;
  const job = listChain.then(async () => {
    let r, j;
    try {
      r = await fetch('/api/albumlists', { method: 'POST', headers: POST, body: JSON.stringify(body) });
      j = await r.json().catch(() => ({}));
    } catch { j = { error: 'Could not reach HomeFlix' }; } finally { listPending--; }
    if (!r || !r.ok) { toast(j.error || 'Something went wrong'); throw new Error(j.error); }
    if (!listPending) D.lists = j.lists || D.lists;
    return j;
  });
  listChain = job.catch(() => {});
  return job;
}
// change it on screen straight away, then save; if saving fails, show what the server really has
async function listSave(body) {
  draw();
  try { await listPost(body); } catch { await loadMusic(); draw(); }
}
const moved = (arr, from, to) => { const a = arr.slice(); const [x] = a.splice(from, 1); a.splice(to, 0, x); return a; };
function moveList(from, to) {
  if (from < 0 || from === to || to < 0 || to >= D.lists.length) return;
  D.lists = moved(D.lists, from, to);
  listSave({ action: 'order', ids: D.lists.map((l) => l.id) });
}
function setListAlbums(l, ids) {
  l.albumIds = ids;
  const live = D.lists.find((x) => x.id === l.id);
  if (live) live.albumIds = ids;
  listSave({ action: 'set', id: l.id, albumIds: ids });
}
async function newList(albumIds) {
  const n = prompt('Name for the new list:');
  if (!n || !n.trim()) return null;
  const j = await listPost({ action: 'create', name: n.trim(), albumIds: albumIds || [] });
  if (mainEl && mainEl.isConnected) draw();
  return D.lists.find((l) => l.id === j.id) || null;
}
function addToList(albumId, anchor) { // small menu next to the button: tick the lists this album belongs to
  document.querySelectorAll('.m-pop').forEach((x) => x.remove());
  const pop = el('div', { class: 'm-pop' }, el('div', { class: 'm-ph' }, 'Album lists'),
    ...D.lists.map((l) => {
      const has = l.albumIds.includes(albumId);
      return el('button', { onclick: async () => { pop.remove(); await listPost({ action: has ? 'remove' : 'add', id: l.id, albumIds: [albumId] }); toast(has ? `Removed from “${l.name}”` : `Added to “${l.name}”`); draw(); } }, (has ? '✓ ' : '') + l.name);
    }),
    el('button', { class: 'new', onclick: () => { pop.remove(); newList([albumId]).catch(() => {}); } }, '＋ New list…'));
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left, innerWidth - 240)) + 'px';
  pop.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - pop.offsetHeight - 90)) + 'px';
  setTimeout(() => document.addEventListener('click', function off(e) { if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener('click', off); } }), 0);
}
function pickAlbums(l) { // choose many albums at once
  const chosen = new Set(l.albumIds);
  const grid = el('div', { class: 'm-pickgrid' });
  const count = el('span', { class: 'm-ca' });
  const paint = () => { count.textContent = chosen.size + (chosen.size === 1 ? ' album' : ' albums'); };
  const fill = (q) => grid.replaceChildren(...D.albums.filter((a) => !q || (a.title + ' ' + a.artist).toLowerCase().includes(q)).map((a) => {
    const c = el('button', { class: 'm-pick' + (chosen.has(a.id) ? ' on' : ''), title: `${a.title} · ${a.artist}`, onclick: () => { if (chosen.has(a.id)) chosen.delete(a.id); else chosen.add(a.id); c.classList.toggle('on', chosen.has(a.id)); paint(); } },
      cover(a.id), el('div', { class: 'm-ct' }, a.title), el('div', { class: 'm-ca' }, a.artist));
    return c;
  }));
  const close = () => { box.remove(); document.removeEventListener('keydown', esc); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const box = el('div', { class: 'm-dlg', onclick: (e) => { if (e.target === box) close(); } }, el('div', { class: 'm-dlgin' },
    el('div', { class: 'm-dlgtop' }, el('h2', {}, l.name), count,
      el('input', { type: 'search', placeholder: 'Search albums', oninput: (e) => fill(e.target.value.trim().toLowerCase()) }),
      el('button', { class: 'btn ghost small', onclick: close }, 'Cancel'),
      el('button', { class: 'btn primary small', onclick: () => {
        close(); // albums already in the list keep their order; new ones go to the end
        setListAlbums(l, [...l.albumIds.filter((id) => chosen.has(id)), ...[...chosen].filter((id) => !l.albumIds.includes(id))]);
      } }, 'Save')), grid));
  fill(''); paint();
  document.addEventListener('keydown', esc);
  document.body.append(box);
}
let drag = null; // { kind: 'list'|'album', list, id }
let arranging = false;
function listShelf(l, i) {
  const isDrag = (k) => drag && drag.kind === k;
  const cards = l.albumIds.map((id) => D.albumById.get(id)).filter(Boolean).map((a, n) => {
    const c = albumCard(a);
    c.draggable = true;
    const shift = (d) => { const from = l.albumIds.indexOf(a.id), to = from + d; if (to >= 0 && to < l.albumIds.length) setListAlbums(l, moved(l.albumIds, from, to)); };
    if (arranging) c.append(el('div', { class: 'm-arr' },
      el('button', { title: 'Move left', disabled: n === 0, onclick: (e) => { e.stopPropagation(); shift(-1); } }, '←'),
      el('button', { title: 'Remove from this list', onclick: (e) => { e.stopPropagation(); setListAlbums(l, l.albumIds.filter((x) => x !== a.id)); } }, '✕'),
      el('button', { title: 'Move right', disabled: n === l.albumIds.length - 1, onclick: (e) => { e.stopPropagation(); shift(1); } }, '→')));
    c.addEventListener('dragstart', (e) => { drag = { kind: 'album', list: l, id: a.id }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', a.title); e.stopPropagation(); });
    c.addEventListener('dragend', () => { drag = null; clearDrop(); });
    c.addEventListener('dragover', (e) => { if (!isDrag('album')) return; e.preventDefault(); e.stopPropagation(); clearDrop(); c.classList.add('drop'); });
    c.addEventListener('drop', (e) => { if (!isDrag('album')) return; e.preventDefault(); e.stopPropagation(); dropAlbum(l, a.id); });
    return c;
  });
  const track = el('div', { class: 'track', 'data-list': l.id }, ...(cards.length ? cards : [el('button', { class: 'm-emptylist', onclick: () => pickAlbums(l) }, '＋ Choose albums')]));
  const by = (d) => track.scrollBy({ left: d * track.clientWidth * 0.85, behavior: 'smooth' });
  const handle = el('span', { class: 'm-grip', draggable: 'true', title: 'Drag to move this list' }, '⠿');
  const sec = el('section', { class: 'row m-shelf' },
    el('div', { class: 'm-shead' }, handle, el('h2', {}, l.name),
      el('div', { class: 'm-sbtns' },
        el('button', { title: 'Move this list up', disabled: i === 0, onclick: () => moveList(i, i - 1) }, '↑'),
        el('button', { title: 'Move this list down', disabled: i === D.lists.length - 1, onclick: () => moveList(i, i + 1) }, '↓'),
        el('button', { title: 'Move this list to the top', disabled: i === 0, onclick: () => moveList(i, 0) }, '⤒'),
        el('button', { onclick: () => pickAlbums(l) }, '＋ Albums'),
        el('button', { onclick: async () => { const n = prompt('Rename list:', l.name); if (n && n.trim()) { await listPost({ action: 'rename', id: l.id, name: n.trim() }); draw(); } } }, 'Rename'),
        el('button', { onclick: async () => { if (confirm(`Delete the list “${l.name}”? Your albums are not deleted.`)) { await listPost({ action: 'delete', id: l.id }); draw(); } } }, 'Delete'))),
    el('div', { class: 'trackwrap' }, el('button', { class: 'arrow l', onclick: () => by(-1) }, '‹'), track, el('button', { class: 'arrow r', onclick: () => by(1) }, '›')));
  handle.addEventListener('dragstart', (e) => { drag = { kind: 'list', id: l.id }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', l.name); });
  handle.addEventListener('dragend', () => { drag = null; clearDrop(); });
  sec.addEventListener('dragover', (e) => { if (!drag) return; e.preventDefault(); clearDrop(); sec.classList.add('drop'); });
  sec.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    if (drag.kind === 'list') { const from = D.lists.findIndex((x) => x.id === drag.id); drag = null; moveList(from, i); }
    else dropAlbum(l, null);
  });
  return sec;
}
const clearDrop = () => document.querySelectorAll('.music .drop').forEach((x) => x.classList.remove('drop'));
function dropAlbum(l, onId) { // onto another album: take its place; onto the row: go to the end
  const { list: from, id } = drag;
  drag = null; clearDrop();
  if (id === onId) return;
  if (from === l) {
    const a = l.albumIds.indexOf(id), b = onId ? l.albumIds.indexOf(onId) : l.albumIds.length - 1;
    if (a !== b) setListAlbums(l, moved(l.albumIds, a, b));
    return;
  }
  // from one list to another: it moves
  if (!l.albumIds.includes(id)) { const at = onId ? l.albumIds.indexOf(onId) : l.albumIds.length; setListAlbums(l, [...l.albumIds.slice(0, at), id, ...l.albumIds.slice(at)]); }
  setListAlbums(from, from.albumIds.filter((x) => x !== id));
}
function albumsHome(q) {
  if (q) return albumsGrid(q);
  return el('div', { class: arranging ? 'arranging' : '' },
    el('div', { class: 'm-btns' },
      el('button', { class: 'btn ghost small', onclick: () => newList([]).then((l) => { if (l) pickAlbums(l); }).catch(() => {}) }, '＋ New list'),
      D.lists.length ? el('button', { class: 'btn small ' + (arranging ? 'primary' : 'ghost'), onclick: () => { arranging = !arranging; draw(); } }, arranging ? 'Done' : 'Rearrange') : null),
    ...D.lists.map(listShelf),
    D.lists.length ? el('h2', { class: 'm-all' }, 'All albums') : null,
    albumsGrid(''));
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
  return el('div', { class: 'm-card', tabindex: 0, onclick: () => { nav = { album: a.id }; draw(); }, onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { nav = { album: a.id }; draw(); } } },
    cover(a.id), el('button', { class: 'm-addl', title: 'Album lists', onclick: (e) => { e.stopPropagation(); addToList(a.id, e.currentTarget); } }, '＋'), el('div', { class: 'm-ct' }, a.title), el('div', { class: 'm-ca' }, a.artist + (a.year ? ' · ' + a.year : '')));
}

function albumView(a) {
  const ts = a.trackIds.map((id) => D.byId.get(id)).filter(Boolean);
  const multiDisc = new Set(ts.map((t) => t.disc)).size > 1;
  return el('div', {},
    el('button', { class: 'm-back', onclick: () => { nav = {}; draw(); } }, '← Back'),
    el('div', { class: 'm-head' }, cover(a.id, 'lg'),
      el('div', {}, el('h1', {}, a.title),
        el('div', { class: 'm-sub' }, el('a', { href: '#', onclick: (e) => { e.preventDefault(); nav = { artist: a.artist }; draw(); } }, a.artist), `${a.year ? ' · ' + a.year : ''} · ${ts.length} songs · ${fmtLong(a.duration)}`),
        playBtns(a.trackIds), el('div', { class: 'm-btns' }, el('button', { class: 'btn ghost small', onclick: (e) => { e.stopPropagation(); addToList(a.id, e.currentTarget); } }, '＋ Album lists')), artTools('album', a.id, a.skipArt, a.art === 'online'))),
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
  const at = new Map([...mainEl.querySelectorAll('[data-list]')].map((t) => [t.dataset.list, t.scrollLeft]));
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
    wrap.append(ui.tab === 'albums' ? albumsHome(q) : ui.tab === 'artists' ? artistsList(q) : ui.tab === 'songs' ? songsList(q) : playlistsList());
  }
  mainEl.append(wrap);
  for (const t of mainEl.querySelectorAll('[data-list]')) if (at.get(t.dataset.list)) t.scrollLeft = at.get(t.dataset.list);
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
.m-card{position:relative}
.m-addl{position:absolute;top:8px;right:8px;z-index:2;width:32px;height:32px;border-radius:50%;background:#000a;color:#fff;font-size:18px;opacity:0;transition:opacity .15s}
.m-card:hover .m-addl,.m-card:focus-within .m-addl{opacity:1}.m-addl:hover{background:var(--accent)}
.m-shelf{margin:0 0 14px;padding:0;border-radius:10px}.m-shelf .m-card{flex:0 0 auto;width:170px;scroll-snap-align:start}
.m-shead{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.m-shead h2{margin:0}
.m-grip{cursor:grab;color:var(--muted);font-size:20px;user-select:none}.m-sbtns{display:flex;gap:2px;margin-left:6px;opacity:0;transition:opacity .15s}
.m-shelf:hover .m-sbtns,.m-shelf:focus-within .m-sbtns,.arranging .m-sbtns{opacity:1}
.m-sbtns button{color:var(--muted);font-size:13.5px;padding:5px 9px;border-radius:7px}.m-sbtns button:hover{background:var(--panel2);color:var(--text)}.m-sbtns button:disabled,.m-arr button:disabled{opacity:.25;pointer-events:none}
.m-shelf.drop{outline:2px dashed var(--accent)}.m-card.drop .m-cover{outline:3px solid var(--accent)}
.m-arr{display:flex;gap:4px;margin-top:6px}.m-arr button{flex:1;background:var(--panel2);color:var(--text);border-radius:6px;padding:6px 0}
.m-emptylist{width:170px;height:170px;border:2px dashed var(--panel2);border-radius:8px;color:var(--muted)}.m-emptylist:hover{color:var(--text)}
.m-all{margin:10px 0 14px;font-size:20px}
.m-dlg{position:fixed;inset:0;z-index:90;background:#000c;display:flex;align-items:center;justify-content:center;padding:20px}
.m-dlgin{background:var(--panel);border:1px solid var(--panel2);border-radius:14px;width:min(1000px,100%);height:min(760px,100%);display:flex;flex-direction:column;overflow:hidden}
.m-dlgtop{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 18px}.m-dlgtop h2{margin:0;font-size:20px}.m-dlgtop input{flex:1;min-width:140px;padding:9px 12px;border-radius:8px;background:var(--bg);color:var(--text);border:1px solid var(--panel2)}
.m-pickgrid{overflow:auto;padding:4px 18px 18px;display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:14px;align-content:start}
.m-pick{text-align:left;min-width:0;color:var(--text);opacity:.6}.m-pick.on{opacity:1}.m-pick.on .m-cover{outline:3px solid var(--accent)}.m-pick .m-cover{margin:3px}
@media (hover:none){.m-addl,.m-sbtns{opacity:1}}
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
