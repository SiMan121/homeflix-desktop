'use strict';
/* Album lists: named rows of albums each person puts together and orders themselves (like collections in Steam).
 * Kept per account. Every saved album also remembers artist+title, so it is found again if its files are re-tagged or
 * moved, and an album that is missing for now (a drive is switched off) keeps its place instead of being forgotten. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

module.exports = function createAlbumLists(ctx) {
  const { DATA, sendJSON, readBody, albums } = ctx; // albums() -> the albums in the library right now
  const FILE = path.join(DATA, 'album-lists.json');
  let DB = {};
  try { DB = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* first run */ }
  let timer = null;
  const save = () => { clearTimeout(timer); timer = setTimeout(() => { try { fs.writeFileSync(FILE, JSON.stringify(DB)); } catch { /* ignore */ } }, 400); };
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const keyOf = (a) => norm(a.artist) + '|' + norm(a.title);
  const listsOf = (user) => (Array.isArray(DB[user]) ? DB[user] : (DB[user] = []));

  function index() {
    const byId = new Map(), byKey = new Map();
    for (const a of albums()) { byId.set(a.id, a); if (!byKey.has(keyOf(a))) byKey.set(keyOf(a), a); }
    return { find: (e) => byId.get(e.id) || byKey.get(e.k) || null, byId };
  }
  const view = (user) => {
    const ix = index();
    return listsOf(user).map((l) => {
      const ids = [];
      for (const e of l.items) { const a = ix.find(e); if (a && !ids.includes(a.id)) ids.push(a.id); }
      return { id: l.id, name: l.name, albumIds: ids };
    });
  };
  // what is asked for first, in that order; anything not asked for afterwards, in the order it had
  const arrange = (all, wanted, idOf) => {
    const left = all.slice(), out = [];
    for (const w of wanted) { const i = left.findIndex((x) => idOf(x) === w); if (i >= 0) out.push(left.splice(i, 1)[0]); }
    return { out, left };
  };

  async function handle(req, res, u, p, hf) {
    if (p !== '/api/albumlists') return false;
    const noMusic = hf.perms && hf.perms.music === false && !hf.admin;
    if (req.method === 'GET') { sendJSON(res, { lists: noMusic ? [] : view(hf.user) }); return true; }
    if (req.method !== 'POST') { sendJSON(res, { error: 'Bad request' }, 400); return true; }
    if (noMusic) { sendJSON(res, { error: 'Your account does not have access to this' }, 403); return true; }
    let b;
    try { b = JSON.parse(await readBody(req, 200000)); } catch { b = null; }
    if (!b || typeof b !== 'object') { sendJSON(res, { error: 'Bad request' }, 400); return true; }
    const fail = (msg, code = 400) => { sendJSON(res, { error: msg }, code); return true; };
    const lists = listsOf(hf.user);
    const ix = index();
    const name = String(b.name || '').trim().slice(0, 80);
    const ids = [...new Set([].concat(b.albumIds || []).map(String))];
    const entries = () => ids.map((id) => ix.byId.get(id)).filter(Boolean).map((a) => ({ id: a.id, k: keyOf(a) }));
    const nowId = (e) => { const a = ix.find(e); return a ? a.id : null; };

    if (b.action === 'create') {
      if (!name) return fail('Give the list a name');
      if (lists.length >= 200) return fail('That is the most lists you can have');
      const l = { id: crypto.randomBytes(6).toString('hex'), name, items: entries() };
      lists.push(l);
      save();
      sendJSON(res, { ok: true, id: l.id, lists: view(hf.user) });
      return true;
    }
    if (b.action === 'order') { // the lists themselves, top to bottom
      const { out, left } = arrange(lists, [].concat(b.ids || []).map(String), (l) => l.id);
      DB[hf.user] = [...out, ...left];
      save();
      sendJSON(res, { ok: true, lists: view(hf.user) });
      return true;
    }
    const l = lists.find((x) => x.id === b.id);
    if (!l) return fail('No such list', 404);
    if (b.action === 'rename') { if (!name) return fail('Give the list a name'); l.name = name; }
    else if (b.action === 'delete') DB[hf.user] = lists.filter((x) => x !== l);
    else if (b.action === 'add') { const have = new Set(l.items.map(nowId)); l.items.push(...entries().filter((e) => !have.has(e.id))); }
    else if (b.action === 'remove') l.items = l.items.filter((e) => !ids.includes(nowId(e)));
    else if (b.action === 'set') { // the albums in this list, in this order; missing-for-now albums stay at the end
      l.items = [...entries(), ...l.items.filter((e) => nowId(e) === null)];
    } else return fail('Bad request');
    save();
    sendJSON(res, { ok: true, lists: view(hf.user) });
    return true;
  }
  const forgetUser = (name) => { for (const k of Object.keys(DB)) if (k.toLowerCase() === String(name).toLowerCase()) delete DB[k]; save(); };
  return { handle, forgetUser };
};
