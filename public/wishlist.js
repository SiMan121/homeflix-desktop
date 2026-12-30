/* Wishlist: look up movies / albums you'd like to buy later and keep a list per person. */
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
const toast = (t) => (window.hfToast ? window.hfToast(t) : null);
let root = null;

async function call(url, opts) {
  const r = await fetch(url, opts);
  let j = {}; try { j = await r.json(); } catch { /* ignore */ }
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}

function open(kind) {
  close();
  const isMovie = kind === 'movie';
  let mine = [];
  const found = el('div', { class: 'wl-grid' });
  const saved = el('div', { class: 'wl-grid' });
  const msg = el('div', { class: 'wl-msg' }, isMovie ? 'Search for a movie you want to buy.' : 'Search for an album you want to buy.');
  const have = () => new Set(mine.map((x) => x.id));
  const input = el('input', { type: 'text', placeholder: isMovie ? 'Movie title…' : 'Album or artist…', onkeydown: (e) => { if (e.key === 'Enter') go(); } });

  const buy = (x) => 'https://www.google.com/search?q=' + encodeURIComponent(`buy ${x.title} ${isMovie ? (x.year || '') + ' blu-ray' : x.sub + ' ' + 'album CD vinyl'}`);
  const card = (x, inList) => {
    const on = have().has(x.id);
    return el('div', { class: 'wl-card' },
      el('div', { class: 'wl-art' }, el('span', {}, isMovie ? '🎬' : '♪'), x.art ? el('img', { src: x.art, alt: '', loading: 'lazy', onerror: (e) => e.target.remove() }) : null,
        x.owned ? el('div', { class: 'wl-own' }, 'In your library') : null),
      el('div', { class: 'wl-t', title: x.title }, x.title),
      el('div', { class: 'wl-s' }, [x.sub, x.year].filter(Boolean).join(' · ')),
      el('div', { class: 'wl-b' },
        inList
          ? el('button', { class: 'btn small', onclick: () => remove(x.id) }, 'Remove')
          : el('button', { class: 'btn small' + (on ? '' : ' primary'), disabled: on, onclick: () => add(x) }, on ? '♥ On wishlist' : '♡ Add'),
        el('a', { class: 'wl-link', href: buy(x), target: '_blank', rel: 'noopener noreferrer' }, 'Find a copy ↗')));
  };
  const drawSaved = () => {
    saved.replaceChildren(...(mine.length ? mine.map((x) => card(x, true)) : [el('div', { class: 'wl-msg' }, 'Nothing here yet.')]));
    head2.textContent = `Your wishlist (${mine.length})`;
  };
  const refreshFound = () => { for (const c of found.querySelectorAll('.wl-card')) c.replaceWith(card(c._x, false)); };
  const mk = (list) => list.map((x) => { const c = card(x, false); c._x = x; return c; });
  async function add(x) {
    try { await call('/api/wishlist', { method: 'POST', headers: POST, body: JSON.stringify({ add: x }) }); mine.unshift(Object.assign({ added: Date.now() }, x)); refreshFound(); drawSaved(); toast('Added to your wishlist'); } catch (e) { toast(e.message); }
  }
  async function remove(id) {
    try { await call('/api/wishlist', { method: 'POST', headers: POST, body: JSON.stringify({ remove: id }) }); mine = mine.filter((x) => x.id !== id); refreshFound(); drawSaved(); } catch (e) { toast(e.message); }
  }
  async function go() {
    const q = input.value.trim();
    if (q.length < 2) return;
    msg.textContent = 'Searching…'; found.replaceChildren();
    try {
      const j = await call(`/api/wishlist/search?kind=${kind}&q=${encodeURIComponent(q)}`);
      msg.textContent = j.results.length ? `${j.results.length} results. Click ♡ Add to save one.` : 'Nothing found. Try fewer words.';
      found.replaceChildren(...mk(j.results));
    } catch (e) { msg.textContent = e.message; }
  }
  const head2 = el('h2', {}, 'Your wishlist');
  root = el('div', { id: 'wlmodal', onclick: (e) => { if (e.target === root) close(); } },
    el('div', { class: 'wl-box' },
      el('div', { class: 'wl-top' }, el('h1', {}, isMovie ? 'Movie wishlist' : 'Album wishlist'), el('button', { class: 'wl-x', title: 'Close', onclick: close }, '✕')),
      el('div', { class: 'wl-search' }, input, el('button', { class: 'btn small primary', onclick: go }, 'Search')),
      msg, found, head2, saved));
  document.body.append(root);
  document.addEventListener('keydown', onKey);
  input.focus();
  call('/api/wishlist').then((j) => { mine = (j.items || []).filter((x) => x.kind === kind); drawSaved(); }).catch(() => drawSaved());
}
function onKey(e) { if (e.key === 'Escape') close(); }
function close() { if (root) { root.remove(); root = null; document.removeEventListener('keydown', onKey); } }

window.HFWishlist = { open, close };

document.head.append(el('style', {}, `
#wlmodal{position:fixed;inset:0;z-index:140;background:rgba(0,0,0,.8);overflow-y:auto;padding:5vh 16px;backdrop-filter:blur(4px)}
.wl-box{max-width:1000px;margin:0 auto;background:var(--panel);border:1px solid var(--panel2);border-radius:14px;padding:22px 24px 28px}
.wl-top{display:flex;justify-content:space-between;align-items:center}.wl-top h1{margin:0;font-size:26px}
.wl-x{color:var(--muted);font-size:20px;padding:6px 10px;border-radius:8px}.wl-x:hover{color:var(--text);background:var(--panel2)}
.wl-search{display:flex;gap:10px;margin:16px 0 8px}.wl-search input{flex:1;padding:11px 14px;border-radius:8px;border:1px solid var(--panel2);background:var(--bg);color:var(--text);font-size:16px}
.wl-msg{color:var(--muted);font-size:14px;margin:6px 0 12px;grid-column:1/-1}
.wl-box h2{margin:26px 0 12px;font-size:19px}
.wl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:16px}
.wl-art{position:relative;aspect-ratio:1;border-radius:8px;background:var(--panel2);display:flex;align-items:center;justify-content:center;font-size:40px;overflow:hidden}
.wl-art img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.wl-own{position:absolute;left:6px;bottom:6px;background:#000c;color:var(--text);font-size:11px;font-weight:700;padding:3px 7px;border-radius:6px}
.wl-t{margin-top:8px;font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wl-s{color:var(--muted);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wl-b{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}.wl-b .btn{padding:6px 12px;font-size:13px}.wl-b .btn[disabled]{opacity:.6;cursor:default;transform:none}
.wl-link{color:var(--muted);font-size:12px}.wl-link:hover{color:var(--text)}
@media (max-width:760px){.wl-box{padding:16px}.wl-grid{grid-template-columns:repeat(auto-fill,minmax(125px,1fr));gap:12px}}
`));
})();
