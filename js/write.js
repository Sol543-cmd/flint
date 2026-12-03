// Flint – Write: a minimal writing mode, chosen per device in Settings.
// It edits the same Obsidian vault (through the same sync engine) with a quiet
// dashboard and an Obsidian-style live-preview editor.
import * as sy from './sync.js';

const { V } = sy;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a, b);
const cleanName = (s) => s.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');

const W = {
  api: null, ed: null, id: null, folder: '', newFolder: '', sel: 0, loading: null,
  statusTimer: null, lastSaved: true,
};
const P = () => W.api.P;
const save = () => W.api.savePrefs();
const SIZES = { s: 16, m: 18, l: 20, xl: 23 };

export function init(api) {
  W.api = api;
  bind();
  sy.on(onSync);
}
export const active = () => P().mode === 'write';

// ---------- entering and leaving ----------
export async function enter({ setup = false } = {}) {
  P().mode = 'write';
  save();
  $('#app').hidden = true;
  $('#write').hidden = false;
  applyLook();
  loadEditorLib().catch(() => {}); // ready for offline writing
  if (setup || P().writeFolder == null) { history.replaceState({ w: 'dash' }, ''); showFolderPick('setup'); return; }
  showDash('replace');
}
export function leave() {
  closeEditor();
  P().mode = 'flint';
  save();
  $('#write').hidden = true;
  W.api.showFlint();
}

function applyLook() {
  const root = $('#write');
  const p = P();
  root.dataset.wtheme = p.wTheme === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : p.wTheme;
  const fam = p.wFont === 'plex' ? "'IBM Plex Mono', ui-monospace, monospace" : (W.api.fonts[p.wFont]?.[1] || "'IBM Plex Mono', monospace");
  root.style.setProperty('--wfont', fam);
  root.style.setProperty('--wsize', `${SIZES[p.wSize] || 18}px`);
  root.classList.toggle('w-nocount', p.wCount === 'off');
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = root.dataset.wtheme === 'dark' ? '#16161a' : '#fbfbf9';
}

function showScreen(name) {
  for (const s of ['dash', 'pick', 'new', 'edit', 'wset']) $(`#w-${s}`).hidden = s !== name;
  W.screen = name;
}

// ---------- dashboard ----------
function showDash(h = 'push', { folder = W.folder, focusSearch = false } = {}) {
  closeEditor();
  W.folder = folder || '';
  if (h === 'push') history.pushState({ w: 'dash', folder: W.folder }, '');
  else if (h === 'replace') history.replaceState({ w: 'dash', folder: W.folder }, '');
  showScreen('dash');
  $('#w-q').value = '';
  renderDash();
  if (focusSearch) setTimeout(() => $('#w-q').focus(), 30);
}

const notesIn = (folder) => [...V.notes.values()].filter((n) => sy.dirName(n.path) === folder);
function subFolders(folder) {
  const set = new Set();
  const pre = folder ? `${folder}/` : '';
  const add = (p) => { if (!p.startsWith(pre) || p === folder) return; const rest = p.slice(pre.length); if (rest) set.add(pre + rest.split('/')[0]); };
  for (const f of V.files.values()) if (f.folder && f.path) add(f.path);
  for (const n of V.notes.values()) { const d = sy.dirName(n.path); if (d) add(d); }
  return [...set].sort(byName);
}
const countUnder = (folder) => [...V.notes.values()].filter((n) => n.path.startsWith(`${folder}/`)).length;
function noteMeta(n) {
  const d = sy.dirName(n.path);
  const f = V.files.get(n.id);
  const t = f?.mtime ? Date.parse(f.mtime) : 0;
  return `${d ? d.split('/').pop() : 'Vault'}${t ? ` · ${W.api.ago(t)}` : ''}`;
}
function recentNotes() {
  const ids = W.api.store.get('wrecent', []).map(sy.resolveId).filter((id) => V.notes.has(id));
  const out = ids.map((id) => V.notes.get(id));
  if (out.length < 6) {
    const more = [...V.notes.values()].filter((n) => !ids.includes(n.id))
      .sort((a, b) => (Date.parse(V.files.get(b.id)?.mtime || 0) || 0) - (Date.parse(V.files.get(a.id)?.mtime || 0) || 0));
    out.push(...more.slice(0, 6 - out.length));
  }
  return out.slice(0, 8);
}
const noteRow = (n, i) => `<li><button class="w-row" data-wopen="${esc(n.id)}" data-i="${i}"><span class="w-row-name">${esc(sy.baseName(n.path))}</span><span class="w-row-meta">${esc(noteMeta(n))}</span></button></li>`;
const folderRow = (p, i) => `<li><button class="w-frow" data-wfolder="${esc(p)}" data-i="${i}"><svg class="ic" aria-hidden="true"><use href="#i-folder"/></svg><span>${esc(p.split('/').pop())}</span><small>${countUnder(p)}</small></button></li>`;

function renderDash() {
  const q = $('#w-q').value.trim().toLowerCase();
  const f = W.folder;
  $('#w-crumb').hidden = !f && !q;
  W.sel = 0;
  if (q) {
    const words = q.split(/\s+/);
    const hit = (s) => words.every((w) => s.toLowerCase().includes(w));
    const folders = [...new Set([...V.files.values()].filter((x) => x.folder && x.path).map((x) => x.path))].filter((p) => hit(p.split('/').pop())).sort(byName).slice(0, 8);
    const notes = [...V.notes.values()].filter((n) => hit(n.path)).sort((a, b) => {
      const an = sy.baseName(a.path).toLowerCase().startsWith(q) ? 0 : 1, bn = sy.baseName(b.path).toLowerCase().startsWith(q) ? 0 : 1;
      return an - bn || byName(sy.baseName(a.path), sy.baseName(b.path));
    }).slice(0, 30);
    $('#w-crumb').innerHTML = `<span>Results for “${esc($('#w-q').value.trim())}”</span>`;
    $('#w-list1h').textContent = 'Notes';
    $('#w-list1').innerHTML = notes.map(noteRow).join('') || '<li class="w-empty">No notes match.</li>';
    $('#w-list2h').hidden = !folders.length;
    $('#w-list2h').textContent = 'Folders';
    $('#w-list2').innerHTML = folders.map((p, i) => folderRow(p, notes.length + i)).join('');
  } else if (f) {
    const parts = f.split('/');
    $('#w-crumb').innerHTML = `<button data-wfolder="">Vault</button>${parts.map((p, i) => `<span>/</span><button data-wfolder="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('')}`;
    const notes = notesIn(f).sort((a, b) => byName(sy.baseName(a.path), sy.baseName(b.path)));
    const subs = subFolders(f);
    $('#w-list1h').textContent = 'Notes';
    $('#w-list1').innerHTML = notes.map(noteRow).join('') || '<li class="w-empty">No notes in this folder yet. Tap + to write one here.</li>';
    $('#w-list2h').hidden = !subs.length;
    $('#w-list2h').textContent = 'Folders';
    $('#w-list2').innerHTML = subs.map((p, i) => folderRow(p, notes.length + i)).join('');
  } else {
    const rec = recentNotes();
    const subs = subFolders('');
    $('#w-list1h').textContent = 'Recent';
    $('#w-list1').innerHTML = rec.map(noteRow).join('') || '<li class="w-empty">Notes you write will show up here.</li>';
    $('#w-list2h').hidden = !subs.length;
    $('#w-list2h').textContent = 'Folders';
    $('#w-list2').innerHTML = subs.map((p, i) => folderRow(p, rec.length + i)).join('');
  }
  markSel();
}
function dashItems() { return $$('#w-dash [data-i]'); }
function markSel() {
  const items = dashItems();
  items.forEach((b, i) => b.classList.toggle('w-sel', i === W.sel && !!$('#w-q').value.trim()));
}

// ---------- folder picking (setup, new note, settings) ----------
function showFolderPick(purpose) {
  W.pickFor = purpose;
  showScreen('pick');
  $('#w-pick-title').textContent = purpose === 'setup' ? 'Where should new notes go?' : 'Save new notes in';
  $('#w-pick-hint').hidden = purpose !== 'setup';
  $('#w-pick-q').value = '';
  renderPick();
  if (purpose !== 'setup') history.pushState({ w: 'pick' }, '');
  setTimeout(() => $('#w-pick-q').focus(), 30);
}
function renderPick() {
  const q = $('#w-pick-q').value.trim().toLowerCase();
  const all = [...new Set([...V.files.values()].filter((x) => x.folder && x.path).map((x) => x.path))].sort(byName);
  const rows = [''].concat(all).filter((p) => !q || p.toLowerCase().includes(q));
  const current = W.pickFor === 'new' ? W.newFolder : P().writeFolder;
  $('#w-pick-list').innerHTML = rows.map((p) => {
    const depth = q ? 0 : p ? p.split('/').length - 1 : 0;
    return `<li><button class="w-frow${p === current ? ' w-cur' : ''}" data-wpick="${esc(p)}" style="padding-left:${depth * 18}px"><svg class="ic" aria-hidden="true"><use href="#i-folder"/></svg><span>${esc(p ? p.split('/').pop() : 'Vault (top folder)')}${q && p.includes('/') ? `<small class="w-sub">${esc(sy.dirName(p))}</small>` : ''}</span>${p === current ? '<small>Current</small>' : ''}</button></li>`;
  }).join('') || '<li class="w-empty">No folders match.</li>';
}
function picked(p) {
  if (W.pickFor === 'setup') { P().writeFolder = p; save(); showDash('replace'); W.api.toast(`New notes will go in ${p || 'the top of your vault'}.`); return; }
  if (W.pickFor === 'settings') { P().writeFolder = p; save(); history.back(); setTimeout(fillSettings, 50); return; }
  if (W.pickFor === 'new') { W.newFolder = p; history.back(); setTimeout(() => { $('#w-new-folder').textContent = p || 'Vault'; $('#w-new-name').focus(); }, 50); }
}

// ---------- new note ----------
function showNew() {
  W.newFolder = W.folder || P().writeFolder || '';
  if (!V.files.size && !V.notes.size) { W.api.toast('Your vault hasn’t downloaded yet.'); return; }
  history.pushState({ w: 'new' }, '');
  showScreen('new');
  $('#w-new-name').value = '';
  $('#w-new-folder').textContent = W.newFolder || 'Vault';
  setTimeout(() => $('#w-new-name').focus(), 30);
}
async function createFromNew() {
  let name = cleanName($('#w-new-name').value);
  if (!name) {
    const d = new Date();
    name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  }
  const path = sy.uniquePath(`${W.newFolder ? `${W.newFolder}/` : ''}${name}.md`);
  const id = await sy.createNote(path, '');
  openEditor(id, 'replace');
}

// ---------- the editor ----------
async function loadEditorLib() {
  if (window.FlintEditor) return;
  if (!W.loading) W.loading = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'vendor/flintwrite.min.js'; s.onload = res; s.onerror = () => { W.loading = null; rej(new Error('The writing editor couldn’t load. Check your connection and try again.')); }; document.head.append(s); });
  await W.loading;
}
async function openEditor(id, h = 'push') {
  const n = V.notes.get(sy.resolveId(id));
  if (!n) { W.api.toast('That note isn’t on this device yet.'); return; }
  try { await loadEditorLib(); } catch (e) { W.api.toast(e.message, 4000); return; }
  closeEditor();
  W.id = n.id;
  const rec = [n.id, ...W.api.store.get('wrecent', []).filter((x) => x !== n.id)].slice(0, 30);
  W.api.store.set('wrecent', rec);
  if (h === 'push') history.pushState({ w: 'edit', id: n.id }, '');
  else if (h === 'replace') history.replaceState({ w: 'edit', id: n.id }, '');
  showScreen('edit');
  const d = sy.dirName(n.path);
  $('#w-path').textContent = `${d ? `${d} / ` : ''}${sy.baseName(n.path)}`;
  const box = $('#w-editor');
  box.innerHTML = '';
  const locked = n.readOnly || n.conflict;
  $('#w-banner').hidden = !locked;
  $('#w-banner').textContent = n.conflict ? 'This note changed in two places. Switch to Flint and open it in Edit to choose what to keep.' : locked ? 'This note uses a format Flint can’t save without changing it, so it opens read-only.' : '';
  W.ed = window.FlintEditor.create({
    parent: box,
    doc: n.local,
    cursor: 'end',
    focus: P().wFocusOn === 'on' ? P().wFocus : 'off',
    typewriter: P().wType === 'on',
    onChange: (text) => {
      if (locked) return;
      sy.editLocal(W.id, text);
      updateCount(text);
      setStatus('typing');
    },
    onEscape: () => history.back(),
    onLink: (target, wiki) => {
      if (!wiki) { if (/^https?:/i.test(target)) window.open(target, '_blank', 'noopener'); return; }
      const t = sy.resolveNote(target.trim(), n.path);
      if (t) openEditor(t.id); else W.api.toast(`“${target}” isn’t in your vault.`);
    },
    onToggleFocus: toggleFocus,
  });
  if (locked) W.ed.view.contentDOM.setAttribute('contenteditable', 'false');
  updateCount(n.local);
  setStatus(n.dirty || n.pendingCreate ? 'pending' : 'saved');
  setTimeout(() => W.ed?.focus(), 30);
}
function closeEditor() {
  if (W.ed) { W.ed.destroy(); W.ed = null; }
  W.id = null;
}
function updateCount(text) {
  const words = (text.replace(/^---\n[\s\S]*?\n---\n?/, '').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;
  $('#w-count').textContent = `${words.toLocaleString()} word${words === 1 ? '' : 's'}`;
}
function setStatus(s) {
  const el = $('#w-status');
  clearTimeout(W.statusTimer);
  if (s === 'typing') { el.textContent = ''; W.statusTimer = setTimeout(() => setStatus(currentState()), 2500); return; }
  el.textContent = { saved: 'Saved', pending: navigator.onLine ? 'Saving…' : 'On this phone', offline: 'On this phone' }[s] || '';
}
function currentState() {
  const n = W.id && V.notes.get(sy.resolveId(W.id));
  if (!n) return 'saved';
  if (n.dirty || n.pendingCreate) return navigator.onLine ? 'pending' : 'offline';
  return 'saved';
}
function toggleFocus() {
  P().wFocusOn = P().wFocusOn === 'on' ? 'off' : 'on';
  if (P().wFocus === 'off' || !P().wFocus) P().wFocus = 'paragraph';
  save();
  W.ed?.setOptions({ focus: P().wFocusOn === 'on' ? P().wFocus : 'off' });
  W.api.toast(P().wFocusOn === 'on' ? `Focus on: ${P().wFocus}` : 'Focus off', 1400);
}

function onSync(type, data) {
  if (!active()) return;
  if (type === 'renamed' && W.id === data.from) {
    W.id = data.to;
    if (history.state?.w === 'edit' && history.state.id === data.from) history.replaceState({ w: 'edit', id: data.to }, '');
  }
  if (type === 'renamed') W.api.store.set('wrecent', W.api.store.get('wrecent', []).map((x) => (x === data.from ? data.to : x)));
  if (type === 'note' && W.ed && data.id === sy.resolveId(W.id) && data.external) {
    const n = V.notes.get(data.id);
    if (n && n.local !== W.ed.getDoc()) W.ed.setDoc(n.local);
  }
  if (['saved', 'status', 'renamed'].includes(type) && W.screen === 'edit' && $('#w-status').textContent !== '') setStatus(currentState());
  if (type === 'tree' && W.screen === 'dash') renderDash();
  if (type === 'tree' && W.screen === 'pick') renderPick();
}

// ---------- writing settings ----------
function showSettings() {
  history.pushState({ w: 'wset' }, '');
  showScreen('wset');
  fillSettings();
}
function fillSettings() {
  const p = P();
  $('#ws-folder').textContent = p.writeFolder ? p.writeFolder : 'Vault (top folder)';
  $('#ws-font').innerHTML = `<option value="plex">IBM Plex Mono (writing)</option>${Object.entries(W.api.fonts).map(([k, f]) => `<option value="${k}">${esc(f[0])}</option>`).join('')}`;
  $('#ws-font').value = p.wFont;
  $('#ws-size').value = p.wSize;
  $('#ws-theme').value = p.wTheme;
  $('#ws-type').value = p.wType;
  $('#ws-focus').value = p.wFocusOn === 'on' ? p.wFocus : 'off';
  $('#ws-count').value = p.wCount;
}

// ---------- history (Android back) ----------
export function onPop(st) {
  st = st || {};
  if (st.w === 'edit' && V.notes.has(sy.resolveId(st.id))) openEditor(st.id, 'none');
  else if (st.w === 'new') { showScreen('new'); }
  else if (st.w === 'wset') { showScreen('wset'); fillSettings(); }
  else if (st.w === 'pick') { showScreen('pick'); renderPick(); }
  else showDash('none', { folder: st.folder || '' });
}

// ---------- wiring ----------
function bind() {
  $('#w-q').addEventListener('input', renderDash);
  $('#w-q').addEventListener('keydown', (e) => {
    const items = dashItems();
    if (e.key === 'ArrowDown') { e.preventDefault(); W.sel = Math.min(items.length - 1, W.sel + 1); markSel(); items[W.sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); W.sel = Math.max(0, W.sel - 1); markSel(); items[W.sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); items[W.sel]?.click(); }
    else if (e.key === 'Escape') { if ($('#w-q').value) { $('#w-q').value = ''; renderDash(); } else $('#w-q').blur(); }
  });
  $('#w-dash').addEventListener('click', (e) => {
    const o = e.target.closest('[data-wopen]');
    if (o) { openEditor(o.dataset.wopen); return; }
    const f = e.target.closest('[data-wfolder]');
    if (f) { showDash('push', { folder: f.dataset.wfolder }); }
  });
  $('#w-plus').addEventListener('click', showNew);
  $('#w-gear').addEventListener('click', showSettings);
  $('#w-pick-q').addEventListener('input', renderPick);
  $('#w-pick-list').addEventListener('click', (e) => { const b = e.target.closest('[data-wpick]'); if (b) picked(b.dataset.wpick); });
  $('#w-new-change').addEventListener('click', () => showFolderPick('new'));
  $('#w-new-cancel').addEventListener('click', () => history.back());
  $('#w-new-form').addEventListener('submit', (e) => { e.preventDefault(); createFromNew(); });
  $('#w-new-name').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); history.back(); } });
  $('#w-back').addEventListener('click', () => history.back());
  $('#w-count').addEventListener('click', () => { P().wCount = 'off'; save(); applyLook(); });
  $('#w-set-back').addEventListener('click', () => history.back());
  $('#ws-change').addEventListener('click', () => showFolderPick('settings'));
  $('#ws-font').addEventListener('change', (e) => { P().wFont = e.target.value; save(); applyLook(); });
  $('#ws-size').addEventListener('change', (e) => { P().wSize = e.target.value; save(); applyLook(); });
  $('#ws-theme').addEventListener('change', (e) => { P().wTheme = e.target.value; save(); applyLook(); });
  $('#ws-type').addEventListener('change', (e) => { P().wType = e.target.value; save(); });
  $('#ws-focus').addEventListener('change', (e) => { const v = e.target.value; P().wFocusOn = v === 'off' ? 'off' : 'on'; if (v !== 'off') P().wFocus = v; save(); });
  $('#ws-count').addEventListener('change', (e) => { P().wCount = e.target.value; save(); applyLook(); });
  $('#ws-sync').addEventListener('click', () => { sy.sync(); W.api.toast('Syncing…', 1500); });
  $('#ws-flint').addEventListener('click', () => leave());
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (active()) applyLook(); });
  window.addEventListener('online', () => { if (W.screen === 'edit') setStatus(currentState()); });
  window.addEventListener('offline', () => { if (W.screen === 'edit') setStatus(currentState()); });
  // Keyboard shortcuts (Bluetooth keyboard).
  document.addEventListener('keydown', (e) => {
    if (!active() || $('#write').hidden) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && !e.shiftKey && k === 'n') { e.preventDefault(); if (W.screen !== 'new') showNew(); return; }
    if (mod && !e.shiftKey && k === 'o') { e.preventDefault(); if (W.screen === 'dash') $('#w-q').focus(); else showDash('push', { folder: '', focusSearch: true }); return; }
    if (mod && !e.shiftKey && k === 'f' && W.screen === 'dash') { e.preventDefault(); $('#w-q').focus(); return; }
    if (mod && e.shiftKey && k === 'f' && W.screen !== 'edit') { e.preventDefault(); toggleFocus(); return; }
    if (e.key === 'Escape' && ['pick', 'wset'].includes(W.screen) && !(W.screen === 'pick' && W.pickFor === 'setup')) { e.preventDefault(); history.back(); }
    if (e.key === 'Escape' && W.screen === 'dash' && document.activeElement !== $('#w-q') && W.folder) { e.preventDefault(); history.back(); }
  });
}
