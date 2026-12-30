'use strict';
/* Watchlist: movies and shows each person wants to watch next (the "pick one for me" button uses this).
 * Kept per account. Entries remember title+year too, so they still match if a file is renamed or moved. */
const fs = require('fs');
const path = require('path');

module.exports = function createWatchlist(ctx) {
  const { DATA, sendJSON, readBody, can, lib } = ctx; // lib() -> { movies, shows }
  const FILE = path.join(DATA, 'watchlist.json');
  let DB = {};
  try { DB = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
  let timer = null;
  const save = () => { clearTimeout(timer); timer = setTimeout(() => { try { fs.writeFileSync(FILE, JSON.stringify(DB)); } catch { /* ignore */ } }, 400); };
  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
  const keyOf = (it) => `${it.type === 'tv' ? 'tv' : 'movie'}|${norm(it.title)}|${it.year || ''}`;
  const find = (id) => { const L = lib(); return L.movies.find((m) => m.id === id) || L.shows.find((s) => s.id === id) || null; };
  const perm = (it) => (it.type === 'tv' ? 'tv' : 'movies');

  // current library ids for what this person saved (oldest first), dropping things no longer in the library
  function resolve(user) {
    const L = lib();
    const byId = new Map([...L.movies, ...L.shows].map((x) => [x.id, x]));
    const byKey = new Map([...L.movies, ...L.shows].map((x) => [keyOf(x), x]));
    const out = [];
    for (const e of DB[user] || []) {
      const it = byId.get(e.id) || byKey.get(e.k);
      if (it && !out.includes(it)) out.push(it);
    }
    return out;
  }

  async function handle(req, res, u, p, hf) {
    if (p !== '/api/watchlist') return false;
    if (!hf || !hf.user) { sendJSON(res, { error: 'Sign in first' }, 401); return true; }
    if (req.method === 'GET') {
      const items = resolve(hf.user).filter((it) => can(hf, perm(it)));
      sendJSON(res, { movies: items.filter((i) => i.type !== 'tv').map((i) => i.id), shows: items.filter((i) => i.type === 'tv').map((i) => i.id) });
      return true;
    }
    if (req.method === 'POST') {
      let b; try { b = JSON.parse(await readBody(req, 2000)); } catch { sendJSON(res, { error: 'Bad request' }, 400); return true; }
      const mine = DB[hf.user] || (DB[hf.user] = []);
      const id = String(b.add || b.remove || '');
      const it = find(id);
      if (b.add) {
        if (!it) { sendJSON(res, { error: 'Not found' }, 404); return true; }
        if (!can(hf, perm(it))) { sendJSON(res, { error: 'Not allowed' }, 403); return true; }
        if (!resolve(hf.user).includes(it)) mine.push({ id: it.id, k: keyOf(it), t: Date.now() });
        save(); sendJSON(res, { ok: true }); return true;
      }
      if (b.remove) {
        const k = it ? keyOf(it) : null;
        DB[hf.user] = mine.filter((e) => e.id !== id && (!k || e.k !== k));
        save(); sendJSON(res, { ok: true }); return true;
      }
    }
    sendJSON(res, { error: 'Bad request' }, 400); return true;
  }
  return { handle };
};
