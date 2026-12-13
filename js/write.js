// Flint – Write: a minimal writing mode, chosen per device in Settings.
// It edits the same Obsidian vault (through the same sync engine) with a blank
// dashboard (a + and a bar along the bottom) and an Obsidian-style live-preview editor.
import * as sy from './sync.js';
import * as spell from './spell.js';

const { V } = sy;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a, b);
const cleanName = (s) => s.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');

const W = {
  api: null, ed: null, id: null, panel: null, folder: '', newFolder: '', sel: 0, loading: null,
  statusTimer: null, wakeLock: null,
};
const P = () => W.api.P;
const save = () => W.api.savePrefs();
const SIZES = { xs: 14, s: 16, m: 18, l: 20, xl: 23, xxl: 26 };
const LINE = { compact: 1.45, normal: 1.75, relaxed: 2.05 };
const PARA = { none: 0, s: 0.25, m: 0.5, l: 0.85 };
const MARGIN = { narrow: 14, normal: 26, wide: 44 };

export function init(api) {
  W.api = api;
  bind();
  sy.on(onSync);
}
export const active = () => P().mode === 'write';

// ---------- the Android app: keep the screen on, hide the notification bar ----------
const isApp = () => !!window.Capacitor?.isNativePlatform?.();
const native = (plugin, method, opts = {}) => (isApp() ? window.Capacitor.nativePromise(plugin, method, opts) : Promise.reject(new Error('Not in the app')));
async function screenOn(on) {
  if (on) {
    try { await native('KeepAwake', 'keepAwake'); return; } catch { /* not in the app, or an older app: use the browser's wake lock */ }
    try {
      if (!W.wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        W.wakeLock = await navigator.wakeLock.request('screen');
        W.wakeLock.addEventListener('release', () => { W.wakeLock = null; });
      }
    } catch { /* not allowed right now; tried again when Flint comes back into view */ }
  } else {
    native('KeepAwake', 'allowSleep').catch(() => {});
    try { await W.wakeLock?.release(); } catch { /* already released */ }
    W.wakeLock = null;
  }
}
// Only in the Android app: Flint in Chrome never goes full screen in Write.
const statusBar = (hidden) => native('StatusBar', hidden ? 'hide' : 'show').catch(() => {});

// ---------- spelling ----------
const spellOn = () => P().wSpell !== 'off';
const qOn = () => P().wQfix === 'on';
const SPELLER = {
  isKnown: (w) => !spellOn() || spell.isKnown(w),
  suggest: (w) => spell.suggest(w, { qfix: qOn() }),
  autofix: (w, o) => spell.autofix(w, { ...o, level: P().wSpell === 'auto' ? 'auto' : 'underline', qfix: qOn() }),
  add: (w) => { W.api.fd.put('dict', w.toLowerCase(), { w }); loadUserWords(); W.api.toast(`“${w}” added to your dictionary.`, 1800); },
  ignore: (w) => spell.ignore(w),
  qfix: qOn,
};
const spellerFor = () => (spellOn() || qOn() ? SPELLER : null);
function loadUserWords() { spell.setUserWords(W.api.fd.all('dict').map((r) => r.w || r.key)); W.ed?.refreshSpell?.(); }
// The dictionary loads once; then the vault's own words are learned a few notes at a time.
function startSpelling() {
  if (!spellOn() && !qOn()) return;
  spell.ready().then(() => {
    loadUserWords();
    W.ed?.refreshSpell?.();
    if (!W.vaultLearned) {
      W.vaultLearned = true;
      setTimeout(() => spell.learnVaultSlowly([...V.notes.values()].map((n) => n.local || '')).then(() => W.ed?.refreshSpell?.()), 1500);
    }
  }).catch(() => {});
}

// ---------- entering and leaving ----------
export async function enter({ setup = false } = {}) {
  P().mode = 'write';
  save();
  $('#app').hidden = true;
  $('#write').hidden = false;
  applyLook();
  screenOn(true);
  statusBar(true);
  loadEditorLib().catch(() => {}); // ready for offline writing
  startSpelling();
  if (setup || P().writeFolder == null) { history.replaceState({ w: 'dash', d: 0 }, ''); showFolderPick('setup'); return; }
  showDash('replace');
}
export function leave() {
  closeEditor();
  screenOn(false);
  statusBar(false);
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
  root.style.setProperty('--wlh', String(LINE[p.wLine] || 1.75));
  root.style.setProperty('--wpara', `${PARA[p.wPara] ?? 0.5}em`);
  root.style.setProperty('--wmargin', `${MARGIN[p.wMargin] ?? 26}px`);
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = root.dataset.wtheme === 'dark' ? '#16161a' : '#fbfbf9';
}

function showScreen(name) {
  for (const s of ['dash', 'pick', 'new', 'edit', 'wset']) $(`#w-${s}`).hidden = s !== name;
  W.screen = name;
}

// ---------- history: every screen knows how many steps it is from the dashboard ----------
const depth = () => history.state?.d || 0;
function go(state, h) {
  if (h === 'push') history.pushState({ ...state, d: depth() + 1 }, '');
  else if (h === 'replace') history.replaceState({ ...state, d: depth() }, '');
}
// Esc: straight back to the empty dashboard from anywhere, saving the note first.
// `then` opens a panel once the dashboard is showing (Ctrl O from a note).
function goDash(then = null) {
  flushEditor();
  W.afterDash = then && typeof then === 'object' && then.panel ? then : null;
  const d = depth();
  if (d > 0) { history.go(-d); return; }
  showDash('none');
  if (W.afterDash) { const n = W.afterDash; W.afterDash = null; showDash('push', n); }
}

// ---------- dashboard ----------
function showDash(h = 'push', { panel = null, folder = '', focusSearch = false } = {}) {
  closeEditor();
  W.panel = panel;
  W.folder = folder || '';
  go({ w: 'dash', panel, folder: W.folder }, h);
  showScreen('dash');
  const open = !!panel;
  $('#w-panel').hidden = !open;
  $('#w-scrim').hidden = !open;
  $$('#w-bar [data-wpanel]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.wpanel === panel)));
  $('#w-searchbox').hidden = panel !== 'search';
  if (panel !== 'search') $('#w-q').value = '';
  if (open) renderPanel();
  if (open && (focusSearch || panel === 'search')) { $('#w-q').focus(); setTimeout(() => { if (W.panel === 'search') $('#w-q').focus(); }, 30); }
  else if (!open && document.activeElement && $('#w-dash').contains(document.activeElement)) document.activeElement.blur();
}
// Bar buttons: open a panel, switch panels, or close the one that's open.
function togglePanel(name) {
  if (W.panel === name) { goDash(); return; }
  if (W.panel) showDash('replace', { panel: name });
  else showDash('push', { panel: name });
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
function recentNotes(max = 12) {
  const ids = W.api.store.get('wrecent', []).map(sy.resolveId).filter((id) => V.notes.has(id));
  const out = [...new Set(ids)].map((id) => V.notes.get(id));
  if (out.length < max) {
    const more = [...V.notes.values()].filter((n) => !ids.includes(n.id))
      .sort((a, b) => (Date.parse(V.files.get(b.id)?.mtime || 0) || 0) - (Date.parse(V.files.get(a.id)?.mtime || 0) || 0));
    out.push(...more.slice(0, max - out.length));
  }
  return out.slice(0, max);
}
const noteRow = (n, i) => `<li><button class="w-row" data-wopen="${esc(n.id)}" data-i="${i}"><span class="w-row-name">${esc(sy.baseName(n.path))}</span><span class="w-row-meta">${esc(noteMeta(n))}</span></button></li>`;
const folderRow = (p, i) => `<li><button class="w-frow" data-wfolder="${esc(p)}" data-i="${i}"><svg class="ic" aria-hidden="true"><use href="#i-folder"/></svg><span>${esc(p.split('/').pop())}</span><small>${countUnder(p)}</small></button></li>`;

function renderPanel() {
  const panel = W.panel;
  if (!panel) return;
  const l1h = $('#w-list1h'), l1 = $('#w-list1'), l2h = $('#w-list2h'), l2 = $('#w-list2'), crumb = $('#w-crumb');
  W.sel = 0;
  crumb.hidden = true;
  l2h.hidden = true;
  l2.innerHTML = '';
  $('#w-panel').setAttribute('aria-label', { recent: 'Recent notes', search: 'Search', folders: 'Folders' }[panel]);
  if (panel === 'recent') {
    l1h.textContent = 'Recent';
    l1.innerHTML = recentNotes().map(noteRow).join('') || '<li class="w-empty">Notes you write will show up here.</li>';
  } else if (panel === 'search') {
    const raw = $('#w-q').value.trim();
    const q = raw.toLowerCase();
    if (!q) {
      l1h.textContent = 'Recent';
      l1.innerHTML = recentNotes(6).map(noteRow).join('');
    } else {
      const words = q.split(/\s+/);
      const hit = (s) => words.every((w) => s.toLowerCase().includes(w));
      const notes = [...V.notes.values()].filter((n) => hit(n.path)).sort((a, b) => {
        const an = sy.baseName(a.path).toLowerCase().startsWith(q) ? 0 : 1, bn = sy.baseName(b.path).toLowerCase().startsWith(q) ? 0 : 1;
        return an - bn || byName(sy.baseName(a.path), sy.baseName(b.path));
      }).slice(0, 30);
      const folders = [...new Set([...V.files.values()].filter((x) => x.folder && x.path).map((x) => x.path))].filter((p) => hit(p.split('/').pop())).sort(byName).slice(0, 8);
      l1h.textContent = 'Notes';
      l1.innerHTML = notes.map(noteRow).join('') || '<li class="w-empty">No notes match.</li>';
      l2h.hidden = !folders.length;
      l2h.textContent = 'Folders';
      l2.innerHTML = folders.map((p, i) => folderRow(p, notes.length + i)).join('');
    }
  } else {
    const f = W.folder;
    const parts = f ? f.split('/') : [];
    crumb.hidden = false;
    crumb.innerHTML = `<span class="w-crumbs"><button data-wfolder="">Vault</button>${parts.map((p, i) => `<span>/</span><button data-wfolder="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('')}</span><button class="w-link w-newhere" data-wnewhere>+ New note here</button>`;
    const subs = subFolders(f);
    const notes = notesIn(f).sort((a, b) => byName(sy.baseName(a.path), sy.baseName(b.path)));
    l1h.textContent = 'Folders';
    l1h.hidden = !subs.length;
    l1.innerHTML = subs.map(folderRow).join('');
    l2h.hidden = false;
    l2h.textContent = 'Notes';
    l2.innerHTML = notes.map((n, i) => noteRow(n, subs.length + i)).join('') || '<li class="w-empty">No notes in this folder yet.</li>';
    return markSel();
  }
  l1h.hidden = false;
  markSel();
}
const panelItems = () => $$('#w-panel [data-i]');
function markSel() {
  const on = W.panel === 'search' && !!$('#w-q').value.trim();
  panelItems().forEach((b, i) => b.classList.toggle('w-sel', on && i === W.sel));
}

// ---------- folder picking (setup, new note, settings) ----------
function showFolderPick(purpose) {
  W.pickFor = purpose;
  showScreen('pick');
  $('#w-pick-title').textContent = purpose === 'setup' ? 'Where should new notes go?' : 'Save new notes in';
  $('#w-pick-hint').hidden = purpose !== 'setup';
  $('#w-pick-q').value = '';
  renderPick();
  if (purpose !== 'setup') go({ w: 'pick', pickFor: purpose }, 'push');
  setTimeout(() => $('#w-pick-q').focus(), 30);
}
function renderPick() {
  const q = $('#w-pick-q').value.trim().toLowerCase();
  const all = [...new Set([...V.files.values()].filter((x) => x.folder && x.path).map((x) => x.path))].sort(byName);
  const rows = [''].concat(all).filter((p) => !q || p.toLowerCase().includes(q));
  const current = W.pickFor === 'new' ? W.newFolder : P().writeFolder;
  $('#w-pick-list').innerHTML = rows.map((p) => {
    const dep = q ? 0 : p ? p.split('/').length - 1 : 0;
    return `<li><button class="w-frow${p === current ? ' w-cur' : ''}" data-wpick="${esc(p)}" style="padding-left:${dep * 18}px"><svg class="ic" aria-hidden="true"><use href="#i-folder"/></svg><span>${esc(p ? p.split('/').pop() : 'Vault (top folder)')}${q && p.includes('/') ? `<small class="w-sub">${esc(sy.dirName(p))}</small>` : ''}</span>${p === current ? '<small>Current</small>' : ''}</button></li>`;
  }).join('') || '<li class="w-empty">No folders match.</li>';
}
function picked(p) {
  if (W.pickFor === 'setup') { P().writeFolder = p; save(); showDash('replace'); W.api.toast(`New notes will go in ${p || 'the top of your vault'}.`); return; }
  if (W.pickFor === 'settings') { P().writeFolder = p; save(); history.back(); setTimeout(fillSettings, 50); return; }
  if (W.pickFor === 'new') { W.newFolder = p; history.back(); setTimeout(() => { $('#w-new-folder').textContent = p || 'Vault'; $('#w-new-name').focus(); }, 50); }
}

// ---------- new note ----------
function showNew(folder = P().writeFolder || '') {
  if (!V.files.size && !V.notes.size) { W.api.toast('Your vault hasn’t downloaded yet.'); return; }
  W.newFolder = folder;
  go({ w: 'new', folder }, 'push');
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
  go({ w: 'edit', id: n.id }, h);
  showScreen('edit');
  const d = sy.dirName(n.path);
  $('#w-path').textContent = `${d ? `${d} / ` : ''}${sy.baseName(n.path)}`;
  const box = $('#w-editor');
  box.innerHTML = '';
  const locked = n.readOnly || n.conflict;
  $('#w-banner').hidden = !locked;
  $('#w-banner').textContent = n.conflict ? 'This note changed in two places. Switch to Flint and open it in Edit to choose what to keep.' : locked ? 'This note uses a format Flint can’t save without changing it, so it opens read-only.' : '';
  W.locked = locked;
  W.ed = window.FlintEditor.create({
    parent: box,
    doc: n.local,
    cursor: 'end',
    focus: P().wFocusOn === 'on' ? P().wFocus : 'off',
    typewriter: P().wType === 'on',
    spell: spellerFor(),
    onChange: (text) => {
      if (locked) return;
      sy.editLocal(W.id, text);
      updateCount(text);
      setStatus('typing');
    },
    onEscape: () => goDash(),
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
// Save what's in the editor right now (including a word the keyboard is still composing)
// and start uploading it, rather than waiting for the usual pause.
function flushEditor() {
  if (!W.ed || !W.id) return;
  const text = W.ed.commit ? W.ed.commit() : W.ed.getDoc();
  const n = V.notes.get(sy.resolveId(W.id));
  if (!n || W.locked) return;
  if (n.local !== text) sy.editLocal(n.id, text);
  if ((n.dirty || n.pendingCreate) && navigator.onLine) sy.sync({ quick: true });
}
function closeEditor() {
  flushEditor();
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
    if (history.state?.w === 'edit' && history.state.id === data.from) history.replaceState({ ...history.state, id: data.to }, '');
  }
  if (type === 'renamed') W.api.store.set('wrecent', W.api.store.get('wrecent', []).map((x) => (x === data.from ? data.to : x)));
  if (type === 'note' && W.ed && data.id === sy.resolveId(W.id) && data.external) {
    const n = V.notes.get(data.id);
    if (n && n.local !== W.ed.getDoc()) W.ed.setDoc(n.local);
  }
  if (['saved', 'status', 'renamed'].includes(type) && W.screen === 'edit' && $('#w-status').textContent !== '') setStatus(currentState());
  if (type === 'tree' && W.screen === 'dash' && W.panel) renderPanel();
  if (type === 'tree' && W.screen === 'pick') renderPick();
}

// ---------- writing settings ----------
function showSettings() {
  go({ w: 'wset' }, W.panel ? 'replace' : 'push');
  showScreen('wset');
  fillSettings();
}
function fillSettings() {
  const p = P();
  $('#ws-folder').textContent = p.writeFolder ? p.writeFolder : 'Vault (top folder)';
  $('#ws-font').innerHTML = `<option value="plex">IBM Plex Mono</option>${Object.entries(W.api.fonts).map(([k, f]) => `<option value="${k}">${esc(f[0])}</option>`).join('')}`;
  $('#ws-font').value = p.wFont;
  $('#ws-size').value = p.wSize;
  $('#ws-theme').value = p.wTheme;
  $('#ws-type').value = p.wType;
  $('#ws-focus').value = p.wFocusOn === 'on' ? p.wFocus : 'off';
  $('#ws-count').value = p.wCount;
  $('#ws-spell').value = p.wSpell;
  $('#ws-q').value = p.wQfix;
  $('#ws-line').value = p.wLine;
  $('#ws-para').value = p.wPara;
  $('#ws-margin').value = p.wMargin;
}

// ---------- history (Android back) ----------
export function onPop(st) {
  st = st || {};
  if (st.w === 'edit' && V.notes.has(sy.resolveId(st.id))) openEditor(st.id, 'none');
  else if (st.w === 'new') { closeEditor(); W.newFolder = st.folder ?? W.newFolder; showScreen('new'); }
  else if (st.w === 'wset') { closeEditor(); showScreen('wset'); fillSettings(); }
  else if (st.w === 'pick') { closeEditor(); W.pickFor = st.pickFor || W.pickFor; showScreen('pick'); renderPick(); }
  else {
    showDash('none', { panel: st.panel || null, folder: st.folder || '' });
    if (W.afterDash && !st.d) { const n = W.afterDash; W.afterDash = null; showDash('push', n); }
  }
}

// ---------- wiring ----------
function bind() {
  $('#w-q').addEventListener('input', renderPanel);
  $('#w-q').addEventListener('keydown', (e) => {
    const items = panelItems();
    if (e.key === 'ArrowDown') { e.preventDefault(); W.sel = Math.min(items.length - 1, W.sel + 1); markSel(); items[W.sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); W.sel = Math.max(0, W.sel - 1); markSel(); items[W.sel]?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { e.preventDefault(); items[W.sel]?.click(); }
  });
  $('#w-panel').addEventListener('click', (e) => {
    const o = e.target.closest('[data-wopen]');
    if (o) { openEditor(o.dataset.wopen); return; }
    if (e.target.closest('[data-wnewhere]')) { showNew(W.folder); return; }
    const f = e.target.closest('[data-wfolder]');
    if (f) showDash(W.panel === 'folders' ? 'push' : 'replace', { panel: 'folders', folder: f.dataset.wfolder });
  });
  $('#w-bar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-wpanel]');
    if (b) togglePanel(b.dataset.wpanel);
  });
  $('#w-scrim').addEventListener('click', () => goDash());
  $('#w-plus').addEventListener('click', () => showNew());
  $('#w-gear').addEventListener('click', showSettings);
  $('#w-pick-q').addEventListener('input', renderPick);
  $('#w-pick-list').addEventListener('click', (e) => { const b = e.target.closest('[data-wpick]'); if (b) picked(b.dataset.wpick); });
  $('#w-new-change').addEventListener('click', () => showFolderPick('new'));
  $('#w-new-cancel').addEventListener('click', () => goDash());
  $('#w-new-form').addEventListener('submit', (e) => { e.preventDefault(); createFromNew(); });
  $('#w-back').addEventListener('click', () => goDash());
  $('#w-count').addEventListener('click', () => { P().wCount = 'off'; save(); applyLook(); });
  $('#w-set-back').addEventListener('click', () => goDash());
  $('#ws-change').addEventListener('click', () => showFolderPick('settings'));
  $('#ws-font').addEventListener('change', (e) => { P().wFont = e.target.value; save(); applyLook(); });
  $('#ws-size').addEventListener('change', (e) => { P().wSize = e.target.value; save(); applyLook(); });
  $('#ws-theme').addEventListener('change', (e) => { P().wTheme = e.target.value; save(); applyLook(); });
  $('#ws-type').addEventListener('change', (e) => { P().wType = e.target.value; save(); });
  $('#ws-focus').addEventListener('change', (e) => { const v = e.target.value; P().wFocusOn = v === 'off' ? 'off' : 'on'; if (v !== 'off') P().wFocus = v; save(); });
  $('#ws-count').addEventListener('change', (e) => { P().wCount = e.target.value; save(); applyLook(); });
  $('#ws-spell').addEventListener('change', (e) => { P().wSpell = e.target.value; save(); startSpelling(); });
  $('#ws-q').addEventListener('change', (e) => { P().wQfix = e.target.value; save(); startSpelling(); });
  $('#ws-line').addEventListener('change', (e) => { P().wLine = e.target.value; save(); applyLook(); });
  $('#ws-para').addEventListener('change', (e) => { P().wPara = e.target.value; save(); applyLook(); });
  $('#ws-margin').addEventListener('change', (e) => { P().wMargin = e.target.value; save(); applyLook(); });
  // Words added on another device arrive with Flint's synced data.
  W.api.fd.onChange(() => { if (active() && spell.isReady()) loadUserWords(); });
  $('#ws-sync').addEventListener('click', () => { sy.sync(); W.api.toast('Syncing…', 1500); });
  $('#ws-flint').addEventListener('click', () => leave());
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (active()) applyLook(); });
  window.addEventListener('online', () => { if (W.screen === 'edit') setStatus(currentState()); });
  window.addEventListener('offline', () => { if (W.screen === 'edit') setStatus(currentState()); });
  // Leaving Flint (home button, switching apps, screen off): save now; when it comes back,
  // keep the screen on and the notification bar hidden again.
  document.addEventListener('visibilitychange', () => {
    if (!active() || $('#write').hidden) return;
    if (document.visibilityState === 'hidden') flushEditor();
    else { screenOn(true); statusBar(true); if (W.screen === 'edit') setTimeout(() => W.ed?.focus(), 50); }
  });
  window.addEventListener('pagehide', () => { if (active()) flushEditor(); });
  // Keyboard shortcuts (Bluetooth keyboard).
  document.addEventListener('keydown', (e) => {
    if (!active() || $('#write').hidden) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && !e.shiftKey && k === 'n') { e.preventDefault(); if (W.screen !== 'new') showNew(); return; }
    if (mod && !e.shiftKey && k === 'o') { e.preventDefault(); if (W.screen === 'dash' && W.panel) showDash('replace', { panel: 'search', focusSearch: true }); else if (W.screen === 'dash') showDash('push', { panel: 'search', focusSearch: true }); else goDash({ panel: 'search', focusSearch: true }); return; }
    if (mod && !e.shiftKey && k === 'f' && W.screen === 'dash') { e.preventDefault(); showDash(W.panel ? 'replace' : 'push', { panel: 'search', focusSearch: true }); return; }
    if (mod && e.shiftKey && k === 'f' && W.screen !== 'edit') { e.preventDefault(); toggleFocus(); return; }
    // With Search open, typing always goes into the search box.
    if (W.screen === 'dash' && W.panel === 'search' && document.activeElement !== $('#w-q') && !mod && e.key.length === 1) $('#w-q').focus();
    // Enter on the empty dashboard starts a new note.
    if (e.key === 'Enter' && !mod && W.screen === 'dash' && !W.panel && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) { e.preventDefault(); showNew(); return; }
    // In a note, if the keyboard's focus wandered off (the phone sat idle, or the keyboard
    // reconnected), put it back in the text where it was, and type the key there.
    if (W.screen === 'edit' && W.ed && !W.ed.view.hasFocus && e.key !== 'Escape' && !e.defaultPrevented && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) {
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab'].includes(e.key) && e.key !== 'Tab') return;
      e.preventDefault();
      W.ed.focus();
      if (!W.locked && !mod && (e.key.length === 1 || e.key === 'Enter')) {
        const v = W.ed.view;
        v.dispatch(v.state.update(v.state.replaceSelection(e.key === 'Enter' ? '\n' : e.key), { scrollIntoView: true, userEvent: 'input' }));
      }
      return;
    }
    // Esc goes back to the empty dashboard from anywhere (the editor handles its own Esc).
    if (e.key === 'Escape' && !e.defaultPrevented) {
      if (W.screen === 'pick' && W.pickFor === 'setup') return;
      if (W.screen === 'dash' && !W.panel) return;
      e.preventDefault();
      goDash();
    }
  });
}
