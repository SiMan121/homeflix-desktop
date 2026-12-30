/* Watchlist: movies / shows to watch next, plus a "pick one for me" button. Saved per account on the server. */
(() => {
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n[k] = v; else if (v === true) n.setAttribute(k, ''); else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
const POST = { 'Content-Type': 'application/json', 'X-HomeFlix': '1' };
const ids = new Set();
let loaded = null, root = null;

function load(force) {
  if (!loaded || force) {
    loaded = fetch('/api/watchlist').then((r) => (r.ok ? r.json() : { movies: [], shows: [] })).then((j) => {
      ids.clear(); for (const i of [...(j.movies || []), ...(j.shows || [])]) ids.add(i);
    }).catch(() => {});
  }
  return loaded;
}
const has = (id) => ids.has(id);
async function toggle(it) {
  const on = !ids.has(it.id);
  if (on) ids.add(it.id); else ids.delete(it.id);
  try {
    const r = await fetch('/api/watchlist', { method: 'POST', headers: POST, body: JSON.stringify(on ? { add: it.id } : { remove: it.id }) });
    if (!r.ok) throw new Error();
  } catch { if (on) ids.delete(it.id); else ids.add(it.id); }
  return ids.has(it.id);
}
/** Button for the details page: "＋ Watchlist" / "✓ On watchlist". */
function button(it) {
  const b = el('button', { class: 'btn' });
  const paint = () => { b.textContent = has(it.id) ? '✓ On watchlist' : '＋ Watchlist'; };
  b.onclick = async () => { b.disabled = true; await toggle(it); b.disabled = false; paint(); };
  paint(); load().then(paint);
  return b;
}

/** Overlay with your list for one kind ('movie' | 'tv') and the randomizer. helpers: { items, card, openDetail, play } */
async function open(kind, h) {
  close();
  await load(true);
  const isTv = kind === 'tv';
  const grid = el('div', { class: 'wl-grid' });
  const stage = el('div', { class: 'wt-stage' });
  const mine = () => h.items.filter((i) => ids.has(i.id)).sort((a, b) => a.title.localeCompare(b.title));
  const pickBtn = el('button', { class: 'btn primary', onclick: pick }, '🎲 Pick one for me');
  const draw = () => {
    const list = mine();
    pickBtn.disabled = !list.length;
    title.textContent = `${isTv ? 'TV' : 'Movie'} watchlist (${list.length})`;
    grid.replaceChildren(...(list.length ? list.map((it) => {
      const c = h.card(it, { onclick: () => { close(); h.openDetail(it); } });
      c.append(el('button', { class: 'wt-x', title: 'Remove from watchlist', onclick: async (e) => { e.stopPropagation(); await toggle(it); draw(); } }, '✕'));
      return c;
    }) : [el('div', { class: 'wl-msg' }, isTv ? 'No shows yet. Open a show and tap "＋ Watchlist".' : 'No movies yet. Open a movie and tap "＋ Watchlist".')]));
  };
  let busy = false;
  async function pick() {
    const list = mine();
    if (!list.length || busy) return;
    busy = true; pickBtn.disabled = true;
    const win = list[Math.floor(Math.random() * list.length)];
    const show = (it, final) => {
      stage.replaceChildren(el('div', { class: 'wt-pick' + (final ? ' final' : '') }, h.card(it, { onclick: () => { close(); h.openDetail(it); } })));
    };
    if (list.length > 1) for (let i = 0; i < 14; i++) { show(list[Math.floor(Math.random() * list.length)], false); await new Promise((r) => setTimeout(r, 60 + i * 14)); }
    show(win, true);
    stage.append(
      el('div', { class: 'wt-q' }, 'Tonight: ', el('b', {}, win.title)),
      el('div', { class: 'wl-b', style: 'justify-content:center' },
        el('button', { class: 'btn primary', onclick: () => { close(); h.play(win); } }, '▶ Watch it'),
        el('button', { class: 'btn', onclick: () => { close(); h.openDetail(win); } }, 'Details'),
        el('button', { class: 'btn', onclick: pick }, '🎲 Pick again')));
    busy = false; pickBtn.disabled = false;
  }
  const title = el('h1', {}, '');
  root = el('div', { id: 'wlmodal', onclick: (e) => { if (e.target === root) close(); } },
    el('div', { class: 'wl-box' },
      el('div', { class: 'wl-top' }, title, el('button', { class: 'wl-x', title: 'Close', onclick: close }, '✕')),
      el('div', { class: 'wt-bar' }, pickBtn), stage, el('h2', {}, 'Your list'), grid));
  document.body.append(root);
  document.addEventListener('keydown', onKey);
  draw();
}
function onKey(e) { if (e.key === 'Escape') close(); }
function close() { if (root) { root.remove(); root = null; document.removeEventListener('keydown', onKey); } }

window.HFWatch = { load, has, toggle, button, open, close };

document.head.append(el('style', {}, `
.wt-bar{margin:16px 0 4px}.wt-stage{text-align:center;margin:8px 0}
.wt-pick{display:inline-block;width:170px;transition:transform .15s}.wt-pick.final{transform:scale(1.12);filter:drop-shadow(0 0 22px var(--accent))}
.wt-q{margin:26px 0 10px;font-size:20px}
.wl-grid .card{position:relative}.wt-x{position:absolute;top:6px;right:6px;z-index:3;background:#000b;color:var(--text);border-radius:50%;width:26px;height:26px;font-size:13px;opacity:0;transition:opacity .15s}
.wl-grid .card:hover .wt-x,.wl-grid .card:focus-within .wt-x{opacity:1}
@media (hover:none){.wt-x{opacity:1}}
`));
})();
