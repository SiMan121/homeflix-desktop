'use strict';
/* Wishlist: things you want to buy later (movies and albums), kept per person.
 * Movies are searched on TMDB (your key), albums on Deezer's free catalogue. */
const fs = require('fs');
const path = require('path');

module.exports = function createWishlist(ctx) {
  const { DATA, sendJSON, readBody, can, movies, albums, tmdb, hasTmdb } = ctx; // movies()/albums() give the current library
  const FILE = path.join(DATA, 'wishlist.json');
  let DB = {};
  try { DB = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
  let timer = null;
  const save = () => { clearTimeout(timer); timer = setTimeout(() => { try { fs.writeFileSync(FILE, JSON.stringify(DB)); } catch { /* ignore */ } }, 500); };
  const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
  const KINDS = { movie: 'movies', album: 'music' }; // kind -> permission

  const owned = (kind, title, sub, year) => {
    try {
      if (kind === 'movie') {
        const n = norm(title);
        return movies().some((m) => norm(m.title) === n && (!year || !m.year || Math.abs(m.year - year) <= 1));
      }
      const t = norm(title), a = norm(sub);
      return albums().some((x) => norm(x.title) === t && (norm(x.artist) === a || norm(x.artist).includes(a) || a.includes(norm(x.artist))));
    } catch { return false; }
  };

  const GENRES = { 28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime', 99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History', 27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Sci-Fi', 10770: 'TV Movie', 53: 'Thriller', 10752: 'War', 37: 'Western' };
  const DEEZER = process.env.HOMEFLIX_DEEZER || 'https://api.deezer.com';

  // movies come from TMDB (your own API key from Settings)
  async function searchMovies(q) {
    if (!hasTmdb()) throw new Error('Add your TMDB API key in HomeFlix Settings to search for movies.');
    const j = await tmdb('/search/movie', { query: q, include_adult: 'false', language: 'en-US', page: 1 });
    return (j.results || []).slice(0, 24).map((x) => ({
      id: 'm' + x.id, kind: 'movie', title: x.title || x.original_title || '', sub: x.original_title && x.original_title !== x.title ? x.original_title : '',
      year: x.release_date ? +String(x.release_date).slice(0, 4) || null : null,
      art: x.poster_path ? 'https://image.tmdb.org/t/p/w342' + x.poster_path : '',
      blurb: String(x.overview || '').slice(0, 240), genre: (x.genre_ids || []).map((g) => GENRES[g]).filter(Boolean)[0] || ''
    })).filter((x) => x.title);
  }

  // albums come from Deezer's free catalogue (no account or key needed)
  async function searchAlbums(q) {
    const r = await fetch(`${DEEZER}/search/album?limit=24&q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'HomeFlix' } });
    if (!r.ok) throw new Error('The music search answered ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error('The music search said: ' + (j.error.message || 'error'));
    return (j.data || []).map((x) => {
      if (!x || !x.id || !x.title) return null;
      const type = x.record_type && x.record_type !== 'album' ? String(x.record_type).toUpperCase() : '';
      const art = x.cover_big || x.cover_medium || x.cover || '';
      return { id: 'a' + x.id, kind: 'album', title: x.title, sub: (x.artist && x.artist.name) || '', year: null,
        art: /^https:\/\//.test(art) && !/\/images\/cover\/\/|\/cover\/\/\d/.test(art) ? art : '',
        blurb: [x.nb_tracks ? x.nb_tracks + (x.nb_tracks === 1 ? ' track' : ' tracks') : '', type].filter(Boolean).join(' · '), genre: '' };
    }).filter(Boolean);
  }

  async function search(kind, q) {
    const list = kind === 'movie' ? await searchMovies(q) : await searchAlbums(q);
    return list.map((x) => Object.assign(x, { owned: owned(kind, x.title, x.sub, x.year) }));
  }

  const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
  const listOf = (user) => (DB[user] || []).map((x) => Object.assign({}, x, { owned: owned(x.kind, x.title, x.sub, x.year) }));

  async function handle(req, res, u, p, hf) {
    if (p !== '/api/wishlist' && p !== '/api/wishlist/search') return false;
    if (!hf || !hf.user) { sendJSON(res, { error: 'Sign in first' }, 401); return true; }
    if (p === '/api/wishlist/search') {
      const kind = u.searchParams.get('kind') === 'album' ? 'album' : 'movie';
      const q = clip(u.searchParams.get('q') || '', 120).trim();
      if (!can(hf, KINDS[kind])) { sendJSON(res, { error: 'Not allowed' }, 403); return true; }
      if (q.length < 2) { sendJSON(res, { results: [] }); return true; }
      try { sendJSON(res, { results: await search(kind, q) }); } catch (e) { sendJSON(res, { error: /TMDB API key/.test(e.message) ? e.message : 'Search needs the internet: ' + e.message }, 502); }
      return true;
    }
    if (req.method === 'GET') {
      const list = listOf(hf.user).filter((x) => can(hf, KINDS[x.kind]));
      sendJSON(res, { items: list });
      return true;
    }
    if (req.method === 'POST') {
      let b; try { b = JSON.parse(await readBody(req, 20000)); } catch { sendJSON(res, { error: 'Bad request' }, 400); return true; }
      const mine = DB[hf.user] || (DB[hf.user] = []);
      if (b.remove) {
        const i = mine.findIndex((x) => x.id === String(b.remove));
        if (i >= 0) mine.splice(i, 1);
        save(); sendJSON(res, { ok: true }); return true;
      }
      if (b.add && typeof b.add === 'object') {
        const a = b.add; const kind = a.kind === 'album' ? 'album' : 'movie';
        if (!can(hf, KINDS[kind])) { sendJSON(res, { error: 'Not allowed' }, 403); return true; }
        const id = clip(a.id, 40);
        if (!/^[ma]\d+$/.test(id) || !a.title) { sendJSON(res, { error: 'Bad request' }, 400); return true; }
        if (!/^https:\/\//.test(String(a.art || ''))) a.art = '';
        if (!mine.some((x) => x.id === id)) {
          mine.unshift({ id, kind, title: clip(a.title, 200), sub: clip(a.sub, 200), year: +a.year || null, art: clip(a.art, 400), blurb: clip(a.blurb, 300), genre: clip(a.genre, 60), added: Date.now() });
          if (mine.length > 2000) mine.length = 2000;
          save();
        }
        sendJSON(res, { ok: true }); return true;
      }
      sendJSON(res, { error: 'Bad request' }, 400); return true;
    }
    sendJSON(res, { error: 'Not found' }, 404); return true;
  }
  return { handle };
};
