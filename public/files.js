/* HomeFlix Files (web / desktop, administrators only). Self-contained: index.html calls HFFiles.render(main) when the Files tab is open.
   Talks to /api/fm/* (see fm.js). Same-origin, so the login cookie (or the desktop app's local key) is sent automatically. */
(() => {
'use strict';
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
const toast = (t) => (window.hfToast ? window.hfToast(t) : null);
const POST = { 'Content-Type': 'application/json', 'X-HomeFlix': '1' };
const KIND_ICON = { movie: '🎬', tv: '📺', video: '🎞️', photo: '🖼️', music: '🎵' };
const KIND_NAME = { movie: 'Movies', tv: 'TV', video: 'Videos', photo: 'Photos', music: 'Music' };
const fileIcon = (name) => {
  const x = (name.split('.').pop() || '').toLowerCase();
  if (/^(mp4|m4v|mkv|webm|mov|avi|wmv|flv|mpg|mpeg|ts|m2ts)$/.test(x)) return '🎬';
  if (/^(mp3|m4a|aac|flac|wav|ogg|oga|opus|wma|aiff|aif|alac|ape|wv)$/.test(x)) return '🎵';
  if (/^(jpg|jpeg|png|webp|gif|bmp|avif|heic)$/.test(x)) return '🖼️';
  if (/^(srt|vtt|ass|ssa|sub)$/.test(x)) return '💬';
  return '📄';
};
const fmtSize = (n) => {
  if (n == null) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + u[i];
};
const fmtDate = (ms) => { if (!ms) return ''; const d = new Date(ms); return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
const join = (a, b) => (a ? a + '/' : '') + b;

async function api(url, opts) {
  let r;
  try { r = await fetch(url, opts); } catch { throw Object.assign(new Error('Could not reach the server'), { status: 0 }); }
  let j = {};
  try { j = await r.json(); } catch { /* not json */ }
  if (!r.ok || j.error) throw Object.assign(new Error(j.error || `Error ${r.status}`), { status: r.status });
  return j;
}
const op = (body) => api('/api/fm/op', { method: 'POST', headers: POST, body: JSON.stringify(body) });
const listUrl = (root, path) => `/api/fm/list?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path || '')}`;

/* ------------------------------------------------------------ state */
const S = { roots: [], root: null, path: '', entries: [], free: null, sel: new Set(), trash: {}, loading: false, uploads: [], error: null };
let mainEl = null, wrap = null, dropEl = null, fileInput = null, dragDepth = 0;
const rootObj = (id) => S.roots.find((r) => r.id === id);
const alive = () => mainEl && mainEl.isConnected && wrap && wrap.isConnected;

async function loadRoots() {
  const j = await api('/api/fm/roots');
  S.roots = j.roots || [];
  if (!rootObj(S.root)) { S.root = S.roots[0] ? S.roots[0].id : null; S.path = ''; }
}
async function go(root, path, keepSel) {
  S.root = root; S.path = path || ''; if (!keepSel) S.sel.clear();
  S.loading = true; S.error = null; draw();
  try {
    const j = await api(listUrl(S.root, S.path));
    if (j.root !== S.root || j.path !== S.path) return;
    S.entries = j.entries || []; S.free = j.free;
    if (!S.path) S.trash[S.root] = !!j.trash;
    for (const n of [...S.sel]) if (!S.entries.some((e) => e.name === n)) S.sel.delete(n);
  } catch (e) { S.entries = []; S.error = e.message; toast(e.message); }
  S.loading = false; draw();
}
const refresh = () => go(S.root, S.path, true);

/* ------------------------------------------------------------ dialogs (window.prompt does not exist in the desktop app) */
function dialog(title, body, buttons, opts = {}) {
  return new Promise((resolve) => {
    const close = (v) => { ov.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    const bar = el('div', { class: 'fm-dbtns' }, ...buttons.map((b) => el('button', { class: 'btn small ' + (b.cls || 'ghost'), 'data-act': b.value, onclick: () => close(b.value) }, b.label)));
    const ov = el('div', { class: 'fm-ov', onmousedown: (e) => { if (e.target === ov) close(null); } },
      el('div', { class: 'fm-dlg' + (opts.wide ? ' wide' : ''), role: 'dialog' }, el('h3', {}, title), body, bar));
    document.addEventListener('keydown', onKey, true);
    document.body.append(ov);
    const f = ov.querySelector('input'); if (f) { f.focus(); f.select(); }
    if (opts.onReady) opts.onReady(close, ov);
  });
}
const confirmDlg = (title, text, okLabel, danger) => dialog(title, el('p', { class: 'fm-p' }, text), [{ label: 'Cancel', value: false }, { label: okLabel, value: true, cls: danger ? 'primary fm-danger' : 'primary' }]).then((v) => v === true);
async function askName(title, label, value) {
  const inp = el('input', { type: 'text', class: 'fm-input', value: value || '', maxlength: 255, autocomplete: 'off', spellcheck: 'false', 'aria-label': label });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.closest('.fm-dlg').querySelector('[data-act=ok]').click(); } });
  const r = await dialog(title, el('div', {}, el('label', { class: 'fm-lbl' }, label), inp), [{ label: 'Cancel', value: null }, { label: 'OK', value: 'ok', cls: 'primary' }]);
  return r === 'ok' ? inp.value.trim() : null;
}

/* ------------------------------------------------------------ actions */
const selNames = () => S.entries.filter((e) => S.sel.has(e.name)).map((e) => e.name);
async function mkdir() {
  const name = await askName('New folder', 'Folder name', '');
  if (!name) return;
  try { await op({ root: S.root, path: S.path, action: 'mkdir', name }); await refresh(); } catch (e) { toast(e.message); }
}
async function rename() {
  const names = selNames();
  if (names.length !== 1) return;
  const name = await askName('Rename', 'New name', names[0]);
  if (!name || name === names[0]) return;
  try { await op({ root: S.root, path: join(S.path, names[0]), action: 'rename', name }); S.sel.clear(); await refresh(); }
  catch (e) { toast(e.status === 409 ? 'Something with that name already exists here' : e.message); }
}
async function del() {
  const names = selNames();
  if (!names.length) return;
  const what = names.length === 1 ? `“${names[0]}”` : `${names.length} items`;
  if (!(await confirmDlg('Delete?', `Delete ${what}? It goes to the trash folder in this library folder, so it can still be recovered until you empty the trash.`, 'Delete', true))) return;
  let bad = 0;
  for (const n of names) { try { await op({ root: S.root, path: join(S.path, n), action: 'delete' }); S.trash[S.root] = true; } catch (e) { bad++; toast(e.message); } }
  S.sel.clear();
  if (!bad) toast(names.length === 1 ? 'Moved to the trash' : `${names.length} items moved to the trash`);
  await refresh();
}
async function emptyTrash() {
  const r = rootObj(S.root);
  if (!(await confirmDlg('Empty the trash?', `Permanently delete everything in the trash of “${r ? r.label : 'this folder'}”? This cannot be undone.`, 'Empty trash', true))) return;
  try { await op({ root: S.root, path: '', action: 'emptytrash' }); S.trash[S.root] = false; toast('Trash emptied'); await refresh(); } catch (e) { toast(e.message); }
}

/* Folder picker for Move: can cross roots */
async function move() {
  const names = selNames();
  if (!names.length) return;
  const P = { root: S.root, path: S.path, dirs: [], free: null, err: null };
  const body = el('div', { class: 'fm-pick' });
  const draw2 = () => {
    const chips = el('div', { class: 'fm-chips' }, ...S.roots.map((r) => el('button', { class: 'fm-chip' + (r.id === P.root ? ' on' : ''), onclick: () => load2(r.id, '') }, (KIND_ICON[r.kind] || '📁') + ' ' + r.label)));
    const segs = P.path ? P.path.split('/') : [];
    const crumbs = el('div', { class: 'fm-crumbs' }, el('button', { onclick: () => load2(P.root, '') }, (rootObj(P.root) || {}).label || 'Root'),
      ...segs.map((s, i) => [el('span', {}, '›'), el('button', { onclick: () => load2(P.root, segs.slice(0, i + 1).join('/')) }, s)]));
    const blocked = (d) => P.root === S.root && names.includes(d.name) && P.path === S.path;
    const list = el('div', { class: 'fm-pickl' },
      P.err ? el('div', { class: 'fm-empty' }, P.err) : null,
      ...P.dirs.map((d) => el('div', { class: 'fm-prow' + (blocked(d) ? ' dis' : ''), onclick: () => { if (!blocked(d)) load2(P.root, join(P.path, d.name)); } }, el('span', { class: 'fm-ic' }, '📁'), el('span', { class: 'fm-nm' }, d.name))),
      !P.err && !P.dirs.length ? el('div', { class: 'fm-empty' }, 'No folders here') : null);
    body.replaceChildren(chips, crumbs, list);
  };
  const load2 = async (root, path) => {
    P.root = root; P.path = path; P.err = null;
    try { const j = await api(listUrl(root, path)); P.dirs = j.entries.filter((e) => e.dir); } catch (e) { P.dirs = []; P.err = e.message; }
    draw2();
  };
  const p = dialog(`Move ${names.length === 1 ? '“' + names[0] + '”' : names.length + ' items'} to…`, el('div', {}, body), [{ label: 'Cancel', value: null }, { label: 'Move here', value: 'go', cls: 'primary' }], { wide: true });
  await load2(P.root, P.path);
  const r = await p;
  if (r !== 'go') return;
  if (P.root === S.root && P.path === S.path) { toast('Those items are already in that folder'); return; }
  let moved = 0;
  for (const n of names) {
    try {
      const body2 = { root: S.root, path: join(S.path, n), action: 'move', toPath: P.path };
      if (P.root !== S.root) body2.toRoot = P.root;
      await op(body2); moved++;
    } catch (e) { toast(e.status === 409 ? `“${n}” already exists in the destination` : e.message); }
  }
  if (moved) toast(moved === 1 ? 'Moved' : `${moved} items moved`);
  S.sel.clear(); await refresh();
}

/* ------------------------------------------------------------ uploads */
let pumping = false;
function addFiles(files, root, path) {
  const list = [...files];
  if (!list.length) return;
  for (const f of list) S.uploads.push({ id: Math.random().toString(36).slice(2), file: f, root, path, pct: 0, state: 'wait', msg: '', xhr: null });
  drawUploads(); pump();
}
function sendOne(u, overwrite) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    u.xhr = x; u.state = 'run'; u.pct = 0; u.msg = ''; drawUploads();
    x.open('PUT', `/api/fm/upload?root=${encodeURIComponent(u.root)}&path=${encodeURIComponent(u.path)}&name=${encodeURIComponent(u.file.name)}`);
    x.setRequestHeader('X-HomeFlix', '1');
    if (overwrite) x.setRequestHeader('X-Overwrite', '1');
    x.upload.onprogress = (e) => { if (e.lengthComputable) { u.pct = e.loaded / e.total; drawUploads(); } };
    x.onload = () => {
      let j = {}; try { j = JSON.parse(x.responseText); } catch { /* ignore */ }
      if (x.status >= 200 && x.status < 300 && !j.error) { u.state = 'done'; u.pct = 1; }
      else if (x.status === 409) { u.state = 'exists'; u.msg = j.error || 'Already exists'; }
      else { u.state = 'err'; u.msg = j.error || `Error ${x.status}`; }
      resolve();
    };
    x.onerror = () => { u.state = 'err'; u.msg = 'Connection lost'; resolve(); };
    x.onabort = () => { u.state = 'cancel'; u.msg = 'Cancelled'; resolve(); };
    x.send(u.file); // the browser sets Content-Length from the file size
  });
}
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (;;) {
      const u = S.uploads.find((x) => x.state === 'wait');
      if (!u) break;
      await sendOne(u, false);
      if (u.state === 'exists') {
        const ok = await confirmDlg('Replace file?', `“${u.file.name}” already exists in that folder. Replace it with the new one?`, 'Replace', false);
        if (ok) await sendOne(u, true); else { u.state = 'skip'; u.msg = 'Skipped'; }
      }
      if (u.state === 'err') toast(`${u.file.name}: ${u.msg}`);
      if (u.state === 'done' && alive() && u.root === S.root && u.path === S.path) refresh();
      drawUploads();
    }
  } finally { pumping = false; }
  if (alive() && S.uploads.some((u) => u.state === 'done')) refresh();
}
function drawUploads() {
  if (!alive()) return;
  const box = wrap.querySelector('.fm-ups');
  if (!box) return;
  box.classList.toggle('hidden', !S.uploads.length);
  const active = S.uploads.some((u) => u.state === 'wait' || u.state === 'run');
  const rows = S.uploads.map((u) => {
    const stateTxt = u.state === 'wait' ? 'Waiting' : u.state === 'run' ? Math.round(u.pct * 100) + '%' : u.state === 'done' ? 'Done' : u.msg;
    return el('div', { class: 'fm-up ' + u.state, 'data-state': u.state }, el('span', { class: 'fm-upn', title: u.file.name }, u.file.name),
      el('span', { class: 'fm-bar' }, el('i', { style: `width:${Math.round(u.pct * 100)}%` })),
      el('span', { class: 'fm-ups-t' }, stateTxt, ' · ', fmtSize(u.file.size)),
      u.state === 'run' || u.state === 'wait' ? el('button', { class: 'fm-x', title: 'Cancel', onclick: () => { if (u.xhr && u.state === 'run') u.xhr.abort(); else { u.state = 'cancel'; u.msg = 'Cancelled'; drawUploads(); } } }, '✕') : null);
  });
  box.replaceChildren(el('div', { class: 'fm-uph' }, el('b', {}, 'Uploads'), active ? null : el('button', { class: 'btn ghost small', onclick: () => { S.uploads = S.uploads.filter((u) => u.state === 'wait' || u.state === 'run'); drawUploads(); } }, 'Clear')), ...rows);
}

/* ------------------------------------------------------------ view */
function draw() {
  if (!alive()) return;
  const r = rootObj(S.root);
  const names = selNames();
  const segs = S.path ? S.path.split('/') : [];
  const chips = el('div', { class: 'fm-chips' }, ...S.roots.map((x) => el('button', { class: 'fm-chip' + (x.id === S.root ? ' on' : ''), title: x.path, onclick: () => go(x.id, '') }, (KIND_ICON[x.kind] || '📁') + ' ' + x.label, el('small', {}, KIND_NAME[x.kind] || x.kind))));
  const crumbs = el('div', { class: 'fm-crumbs' },
    el('button', { onclick: () => go(S.root, '') }, r ? r.label : 'Root'),
    ...segs.map((s, i) => [el('span', {}, '›'), el('button', { onclick: () => go(S.root, segs.slice(0, i + 1).join('/')) }, s)]),
    el('span', { class: 'fm-free' }, S.free != null ? `${fmtSize(S.free)} free on this disk` : ''));
  const tb = el('div', { class: 'fm-tb' },
    el('button', { class: 'btn ghost small', 'data-act': 'mkdir', onclick: mkdir }, '＋ New folder'),
    el('button', { class: 'btn ghost small', 'data-act': 'upload', onclick: () => fileInput.click() }, '⬆ Upload'),
    el('span', { class: 'fm-sep' }),
    el('button', { class: 'btn ghost small', 'data-act': 'rename', disabled: names.length === 1 ? null : '', onclick: rename }, '✎ Rename'),
    el('button', { class: 'btn ghost small', 'data-act': 'move', disabled: names.length ? null : '', onclick: move }, '➜ Move'),
    el('button', { class: 'btn ghost small fm-danger', 'data-act': 'delete', disabled: names.length ? null : '', onclick: del }, '🗑 Delete'),
    S.trash[S.root] ? el('button', { class: 'btn ghost small fm-danger', 'data-act': 'emptytrash', onclick: emptyTrash }, 'Empty trash') : null,
    names.length ? el('span', { class: 'fm-selct' }, `${names.length} selected`) : null);
  const all = S.entries.length && names.length === S.entries.length;
  const head = el('div', { class: 'fm-row fm-hd' },
    el('input', { type: 'checkbox', title: 'Select all', 'aria-label': 'Select all', onchange: (e) => { if (e.target.checked) S.entries.forEach((x) => S.sel.add(x.name)); else S.sel.clear(); draw(); } }),
    el('span', { class: 'fm-ic' }), el('span', { class: 'fm-nm' }, 'Name'), el('span', { class: 'fm-sz' }, 'Size'), el('span', { class: 'fm-dt' }, 'Modified'));
  head.firstChild.checked = !!all;
  const rows = S.entries.map((e) => {
    const cb = el('input', { type: 'checkbox', 'aria-label': 'Select ' + e.name, onclick: (ev) => ev.stopPropagation(), onchange: () => { if (cb.checked) S.sel.add(e.name); else S.sel.delete(e.name); draw(); } });
    cb.checked = S.sel.has(e.name);
    return el('div', { class: 'fm-row fm-item' + (S.sel.has(e.name) ? ' sel' : ''), 'data-name': e.name, 'data-dir': e.dir ? '1' : '0', onclick: () => { if (e.dir) go(S.root, join(S.path, e.name)); else { if (S.sel.has(e.name)) S.sel.delete(e.name); else S.sel.add(e.name); draw(); } } },
      cb, el('span', { class: 'fm-ic' }, e.dir ? '📁' : fileIcon(e.name)), el('span', { class: 'fm-nm', title: e.name }, e.name),
      el('span', { class: 'fm-sz' }, e.dir ? '' : fmtSize(e.size)), el('span', { class: 'fm-dt' }, fmtDate(e.mtime)));
  });
  const list = el('div', { class: 'fm-list' }, head,
    S.loading && !S.entries.length ? el('div', { class: 'fm-empty' }, 'Loading…') : null,
    S.error ? el('div', { class: 'fm-empty' }, S.error) : null,
    !S.loading && !S.error && !S.entries.length ? el('div', { class: 'fm-empty' }, 'This folder is empty. Drop files here to upload.') : null,
    ...rows);
  const ups = el('div', { class: 'fm-ups hidden' });
  wrap.replaceChildren(
    el('h2', { class: 'fm-title' }, 'Files', el('small', {}, 'Manage the files inside your library folders. Deleted items go to a trash folder.')),
    S.roots.length ? chips : el('div', { class: 'fm-empty' }, S.error || 'No library folders are set up yet. Add some in Settings.'),
    ...(S.roots.length ? [crumbs, tb, list, ups] : []));
  drawUploads();
}

/* drag and drop anywhere on the page while the Files tab is open */
const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
function bindDrop() {
  if (bindDrop.done) return; bindDrop.done = true;
  const show = (on) => { if (dropEl) dropEl.classList.toggle('on', on && alive() && !!S.root); };
  window.addEventListener('dragenter', (e) => { if (!alive() || !hasFiles(e)) return; e.preventDefault(); dragDepth++; show(true); });
  window.addEventListener('dragover', (e) => { if (!alive() || !hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  window.addEventListener('dragleave', (e) => { if (!alive() || !hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) show(false); });
  window.addEventListener('drop', (e) => {
    if (!alive() || !hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; show(false);
    if (!S.root) return;
    const files = [];
    const items = [...(e.dataTransfer.items || [])];
    let skipped = 0;
    if (items.length && items[0].webkitGetAsEntry) {
      for (const it of items) { const en = it.webkitGetAsEntry(); if (en && en.isDirectory) skipped++; else { const f = it.getAsFile(); if (f) files.push(f); } }
    } else files.push(...e.dataTransfer.files);
    if (skipped) toast('Folders can’t be uploaded, only files');
    addFiles(files, S.root, S.path);
  });
}

async function render(main) {
  mainEl = main;
  bindDrop();
  wrap = el('div', { class: 'files' });
  fileInput = el('input', { type: 'file', multiple: '', class: 'hidden', 'data-fm-input': '1', onchange: (e) => { addFiles(e.target.files, S.root, S.path); e.target.value = ''; } });
  dropEl = el('div', { class: 'fm-drop' }, el('div', {}, '⬆ Drop files to upload here'));
  main.append(wrap, fileInput, dropEl);
  dragDepth = 0;
  draw();
  try { await loadRoots(); } catch (e) { S.error = e.message; toast(e.message); draw(); return; }
  if (!alive()) return;
  if (S.root) await go(S.root, S.path, true); else draw();
}

window.HFFiles = { render };

const css = `
.files{padding:92px 4vw 40px;max-width:1100px;margin:0 auto}
.fm-title{font-size:26px;font-weight:800;display:flex;align-items:baseline;gap:14px;flex-wrap:wrap;margin-bottom:16px}
.fm-title small{font-size:13px;color:var(--muted);font-weight:400}
.fm-chips{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px}
.fm-chip{padding:8px 14px;border-radius:20px;background:var(--panel2);color:var(--muted);font-weight:600;display:inline-flex;align-items:center;gap:6px}
.fm-chip small{font-weight:400;font-size:11.5px;opacity:.75}
.fm-chip:hover{color:var(--text)}
.fm-chip.on{background:var(--text);color:#111}
.fm-crumbs{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:12px;font-size:15px}
.fm-crumbs button{padding:3px 8px;border-radius:6px;color:#dcdce6;font-weight:600}
.fm-crumbs button:hover{background:var(--panel2);color:#fff}
.fm-crumbs>span{color:var(--muted)}
.fm-crumbs .fm-free{margin-left:auto;font-size:13px;color:var(--muted)}
.fm-tb{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.fm-tb .btn[disabled]{opacity:.4;pointer-events:none}
.fm-sep{width:1px;height:22px;background:#3a3a48;margin:0 4px}
.fm-selct{margin-left:auto;color:var(--muted);font-size:13px}
.fm-danger{color:#ff9a9a}
.btn.primary.fm-danger{background:#e5484d;color:#fff}
.fm-list{background:var(--panel);border-radius:12px;overflow:hidden}
.fm-row{display:grid;grid-template-columns:26px 28px 1fr 90px 170px;gap:10px;align-items:center;padding:9px 14px;border-bottom:1px solid #22222d}
.fm-row:last-child{border-bottom:0}
.fm-row input[type=checkbox]{width:18px;height:18px;accent-color:var(--accent);cursor:pointer}
.fm-hd{color:var(--muted);font-size:12.5px;text-transform:uppercase;letter-spacing:.05em;background:#101018}
.fm-item{cursor:pointer}
.fm-item:hover{background:#1c1c27}
.fm-item.sel{background:#2a1d24}
.fm-ic{font-size:18px;text-align:center}
.fm-nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-sz,.fm-dt{color:var(--muted);font-size:13px;text-align:right;white-space:nowrap}
.fm-empty{padding:28px;text-align:center;color:var(--muted)}
.fm-ups{margin-top:16px;background:var(--panel);border-radius:12px;padding:10px 14px}
.fm-uph{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px}
.fm-up{display:grid;grid-template-columns:minmax(80px,1.2fr) 2fr minmax(120px,auto) 24px;gap:12px;align-items:center;padding:5px 0;font-size:13.5px}
.fm-upn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-bar{height:8px;border-radius:4px;background:#2a2a38;overflow:hidden}
.fm-bar i{display:block;height:100%;background:var(--accent);transition:width .15s}
.fm-up.done .fm-bar i{background:#3cb371}
.fm-up.err .fm-bar i,.fm-up.skip .fm-bar i,.fm-up.cancel .fm-bar i{background:#777}
.fm-up.err .fm-ups-t{color:#ff9a9a}
.fm-ups-t{color:var(--muted);text-align:right;white-space:nowrap}
.fm-x{color:var(--muted)}.fm-x:hover{color:#fff}
.fm-drop{position:fixed;inset:0;z-index:90;display:none;align-items:center;justify-content:center;background:rgba(10,10,16,.82);border:3px dashed var(--accent2);margin:12px;border-radius:18px;font-size:26px;font-weight:700;pointer-events:none}
.fm-drop.on{display:flex}
.fm-ov{position:fixed;inset:0;z-index:120;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:16px;backdrop-filter:blur(3px)}
.fm-dlg{background:var(--panel);border-radius:14px;padding:22px 24px;width:min(420px,100%);box-shadow:0 20px 80px #000a;max-height:90vh;display:flex;flex-direction:column}
.fm-dlg.wide{width:min(560px,100%)}
.fm-dlg h3{font-size:19px;margin-bottom:12px;overflow-wrap:anywhere}
.fm-p{line-height:1.5;color:#dcdce6}
.fm-lbl{display:block;color:var(--muted);font-size:13px;margin-bottom:6px}
.fm-input{width:100%;padding:10px 12px;border-radius:8px;background:var(--panel2);color:var(--text);border:1px solid #3a3a48;font:inherit}
.fm-dbtns{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}
.fm-pick .fm-chips{margin-bottom:8px}
.fm-pickl{background:var(--bg);border-radius:10px;height:260px;overflow-y:auto}
.fm-prow{display:flex;gap:10px;align-items:center;padding:9px 12px;cursor:pointer;border-bottom:1px solid #1a1a24}
.fm-prow:hover{background:#1c1c27}.fm-prow.dis{opacity:.4;cursor:not-allowed}
@media (max-width:760px){
  .fm-row{grid-template-columns:26px 24px 1fr 72px;padding:9px 10px}.fm-dt{display:none}
  .fm-up{grid-template-columns:1fr 1fr;}.fm-ups-t{text-align:left}
}`;
document.head.append(el('style', {}, css));
})();
