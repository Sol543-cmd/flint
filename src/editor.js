// Flint – Write: the writing editor (CodeMirror 6), with Obsidian-style live preview.
// Formatting symbols are hidden unless the cursor touches that bit of formatting;
// heading and list markers show only on the line being edited.
import { EditorState, EditorSelection, RangeSetBuilder, Compartment, Prec, StateField, StateEffect, Transaction } from '@codemirror/state';
import { EditorView, Decoration, ViewPlugin, WidgetType, keymap, drawSelection, showTooltip } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxTree, indentUnit } from '@codemirror/language';
import { markdown, markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { search, searchKeymap, openSearchPanel } from '@codemirror/search';
import { tags as t } from '@lezer/highlight';

// ---------- extra syntax: ==highlight== and [[wikilinks]] ----------
const Punct = /[\p{P}\p{S}]/u;
const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };
const Highlight = {
  defineNodes: [{ name: 'Highlight', style: { 'Highlight/...': t.special(t.content) } }, { name: 'HighlightMark', style: t.processingInstruction }],
  parseInline: [{
    name: 'Highlight',
    parse(cx, next, pos) {
      if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
      const before = cx.slice(pos - 1, pos), after = cx.slice(pos + 2, pos + 3);
      const sB = /\s|^$/.test(before), sA = /\s|^$/.test(after), pB = Punct.test(before), pA = Punct.test(after);
      return cx.addDelimiter(HighlightDelim, pos, pos + 2, !sA && (!pA || sB || pB), !sB && (!pB || sA || pA));
    },
    after: 'Emphasis',
  }],
};
const WikiLink = {
  defineNodes: [{ name: 'WikiLink' }, { name: 'WikiLinkMark', style: t.processingInstruction }],
  parseInline: [{
    name: 'WikiLink',
    parse(cx, next, pos) {
      if (next !== 91 || cx.char(pos + 1) !== 91) return -1;
      const embed = pos > cx.offset && cx.char(pos - 1) === 33;
      const rest = cx.slice(pos + 2, cx.end);
      const close = rest.indexOf(']]');
      if (close <= 0 || rest.slice(0, close).includes('\n') || rest.slice(0, close).includes('[')) return -1;
      const end = pos + 2 + close + 2;
      const start = embed ? pos - 1 : pos;
      return cx.addElement(cx.elt('WikiLink', start, end, [cx.elt('WikiLinkMark', start, pos + 2), cx.elt('WikiLinkMark', end - 2, end)]));
    },
    before: 'Link',
  }],
};

// ---------- widgets ----------
class Bullet extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'fw-bullet'; s.textContent = '•'; return s; }
}
class Check extends WidgetType {
  constructor(on, pos) { super(); this.on = on; this.pos = pos; }
  eq(o) { return o.on === this.on && o.pos === this.pos; }
  toDOM(view) {
    const b = document.createElement('input');
    b.type = 'checkbox';
    b.className = 'fw-check';
    b.checked = this.on;
    b.setAttribute('aria-label', this.on ? 'Done' : 'Not done');
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.on ? ' ' : 'x' } });
    });
    return b;
  }
  ignoreEvent() { return false; }
}
// The start of a list line (indent, bullet or number or checkbox, and the space after it),
// drawn as one piece exactly `width` characters wide, so wrapped text lines up under the text.
class ListPrefix extends WidgetType {
  constructor(kind, label, cols, width, checkPos, on) { super(); Object.assign(this, { kind, label, cols, width, checkPos, on }); }
  eq(o) { return o.kind === this.kind && o.label === this.label && o.cols === this.cols && o.width === this.width && o.checkPos === this.checkPos && o.on === this.on; }
  toDOM(view) {
    const s = document.createElement('span');
    s.className = `fw-lp fw-lp-${this.kind}`;
    s.style.width = `${this.width}ch`;
    s.style.paddingLeft = `${this.cols}ch`;
    if (this.kind === 'task') {
      const b = document.createElement('input');
      b.type = 'checkbox';
      b.className = 'fw-check';
      b.checked = this.on;
      b.setAttribute('aria-label', this.on ? 'Done' : 'Not done');
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => {
        e.preventDefault();
        view.dispatch({ changes: { from: this.checkPos, to: this.checkPos + 1, insert: this.on ? ' ' : 'x' } });
      });
      s.append(b);
    } else s.textContent = this.label;
    return s;
  }
  ignoreEvent(e) { return e.type !== 'mousedown' && e.type !== 'click' ? true : !(e.target instanceof HTMLInputElement) ? false : true; }
}
// A list line: indent, marker (- * + or 1. 1)), at least one space, and an optional [ ] checkbox.
const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[([ xX])\](?:[ \t]+|$))?/;
const colsOf = (ws) => { let c = 0; for (const ch of ws) c = ch === '\t' ? c + 4 - (c % 4) : c + 1; return c; };
const isListText = (t) => LIST_RE.test(t);

class Rule extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.className = 'fw-hr'; return s; }
}

const hide = Decoration.replace({});
const bullet = Decoration.replace({ widget: new Bullet() });
const mk = (cls) => Decoration.mark({ class: cls });
const MARKS = {
  Emphasis: mk('fw-em'), StrongEmphasis: mk('fw-strong'), Strikethrough: mk('fw-strike'), Highlight: mk('fw-hl'),
  InlineCode: mk('fw-code'), Link: mk('fw-link'), WikiLink: mk('fw-link'), URL: mk('fw-url'),
};
const lineDeco = (cls) => Decoration.line({ class: cls });
const INLINE_MARK = { EmphasisMark: 1, StrikethroughMark: 1, HighlightMark: 1, CodeMark: 1 };

// Does the selection touch [from, to]? (Touching an edge counts, so symbols stay visible
// while you finish typing a word and disappear once you move on.)
function touches(sel, from, to) {
  for (const r of sel.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}
function activeLines(state) {
  const lines = new Set();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number, b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) lines.add(n);
  }
  return lines;
}

function buildPreview(view) {
  const { state } = view;
  const sel = state.selection;
  const lines = activeLines(state);
  const deco = [];
  const add = (from, to, d) => { if (to > from || d.point) deco.push(d.range(from, to)); };
  const tree = syntaxTree(state);
  const codeLines = new Set();
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter: (node) => {
        const name = node.name;
        const line = state.doc.lineAt(node.from);
        const onLine = lines.has(line.number);
        if (/^ATXHeading(\d)$/.test(name)) {
          deco.push(lineDeco(`fw-h fw-h${name.slice(-1)}`).range(line.from));
          return;
        }
        if (name === 'HeaderMark') {
          if (/^Setext/.test(node.node.parent?.name || '')) return;
          if (!onLine && state.doc.sliceString(node.to, node.to + 1) === ' ') add(node.from, node.to + 1, hide);
          else deco.push(mk('fw-mark').range(node.from, node.to));
          return;
        }
        if (name === 'Blockquote') {
          for (let n = line.number; n <= state.doc.lineAt(node.to).number; n++) deco.push(lineDeco('fw-quote').range(state.doc.line(n).from));
          return;
        }
        if (name === 'QuoteMark') {
          if (!onLine) add(node.from, state.doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to, hide);
          else deco.push(mk('fw-mark').range(node.from, node.to));
          return;
        }
        if (name === 'HorizontalRule') {
          if (!onLine) add(node.from, node.to, Decoration.replace({ widget: new Rule() }));
          return;
        }
        if (name === 'FencedCode') {
          for (let n = line.number; n <= state.doc.lineAt(node.to).number; n++) { codeLines.add(n); deco.push(lineDeco('fw-codeblock').range(state.doc.line(n).from)); }
          return false;
        }
        if (name === 'CodeBlock' || name === 'SetextHeading1' || name === 'SetextHeading2') return undefined;
        if (MARKS[name]) {
          deco.push(MARKS[name].range(node.from, node.to));
          const active = touches(sel, node.from, node.to);
          if (name === 'Link') {
            if (!active) {
              // [text](url): hide "[" and "](url)"
              const c = node.node.cursor();
              let open = null, close = null;
              if (c.firstChild()) do { if (c.name === 'LinkMark') { if (open === null) open = c.from; else if (close === null) close = c.from; } } while (c.nextSibling());
              if (open !== null && close !== null) { add(open, open + 1, hide); add(close, node.to, hide); }
            }
            return false;
          }
          if (name === 'WikiLink') {
            if (!active) {
              const text = state.doc.sliceString(node.from, node.to);
              const lead = text.startsWith('!') ? 3 : 2;
              const pipe = text.indexOf('|');
              add(node.from, node.from + (pipe > 0 ? pipe + 1 : lead), hide);
              add(node.to - 2, node.to, hide);
            }
            return false;
          }
          if (name === 'URL') return false;
          // Emphasis, strong, strike, highlight, code: hide their marks when inactive.
          if (!active) {
            const c = node.node.cursor();
            if (c.firstChild()) do { if (INLINE_MARK[c.name]) add(c.from, c.to, hide); } while (c.nextSibling());
          } else {
            const c = node.node.cursor();
            if (c.firstChild()) do { if (INLINE_MARK[c.name]) deco.push(mk('fw-mark').range(c.from, c.to)); } while (c.nextSibling());
          }
          return undefined;
        }
        return undefined;
      },
    });
  }
  // Line by line: lists and the space that marks a new paragraph.
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (codeLines.has(line.number)) continue;
      const prev = line.number > 1 ? state.doc.line(line.number - 1) : null;
      const m = LIST_RE.exec(line.text);
      // A little extra space above each new line, so lines read as paragraphs (nothing is added to the note).
      if (prev && prev.text.trim() && !codeLines.has(prev.number) && !(m && isListText(prev.text))) deco.push(lineDeco('fw-gap').range(line.from));
      if (!m) continue;
      const ws = m[1], marker = m[2], task = !!m[4];
      const cols = colsOf(ws);
      const end = line.from + m[0].length;
      // Raw symbols show only while the cursor is inside them; right after them, the bullet shows.
      const inside = sel.ranges.some((r) => r.from < end && r.to >= line.from && !(r.empty && r.from === end));
      const ordered = /\d/.test(marker);
      let width;
      if (inside) {
        width = cols + (m[0].length - ws.length);
        deco.push(mk('fw-mark').range(line.from + ws.length, line.from + ws.length + marker.length));
      } else {
        const kind = task ? 'task' : ordered ? 'num' : 'bullet';
        width = cols + (task ? 3 : ordered ? marker.length + 1 : 2);
        const checkPos = task ? line.from + m[0].indexOf('[') + 1 : -1;
        deco.push(Decoration.replace({ widget: new ListPrefix(kind, ordered ? marker : '•', cols, width, checkPos, task && /x/i.test(m[5])) }).range(line.from, end));
      }
      deco.push(Decoration.line({ class: `fw-li${task && /x/i.test(m[5]) ? ' fw-done' : ''}`, attributes: { style: `padding-left:${width}ch;text-indent:-${width}ch` } }).range(line.from));
    }
  }
  deco.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
  const b = new RangeSetBuilder();
  let lastTo = -1;
  for (const r of deco) {
    // Skip a replacement that overlaps an earlier one (can happen with nested marks).
    if (r.value.spec?.widget !== undefined || r.value === hide) {
      if (r.from < lastTo) continue;
      lastTo = Math.max(lastTo, r.to);
    }
    b.add(r.from, r.to, r.value);
  }
  return b.finish();
}

const preview = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = buildPreview(view); this.tree = syntaxTree(view.state); }
  update(u) {
    const tree = syntaxTree(u.state);
    if (u.docChanged || u.viewportChanged || u.selectionSet || tree !== this.tree) { this.decorations = buildPreview(u.view); this.tree = tree; }
  }
}, { decorations: (v) => v.decorations });

// ---------- focus: dim everything but the current sentence or paragraph ----------
function focusRange(state, kind) {
  const head = state.selection.main.head;
  const doc = state.doc;
  // Each line is a paragraph: Enter starts a new one, and the finished line dims.
  const cur = doc.lineAt(head);
  const from = cur.from, to = cur.to;
  if (kind !== 'sentence') return { from, to };
  const text = doc.sliceString(from, to);
  const off = head - from;
  const re = /[.!?…]+["'”’)\]]*(\s+|$)|\n/g;
  let s = 0, e = text.length, m;
  while ((m = re.exec(text))) {
    const endAt = m.index + m[0].length;
    if (endAt <= off && endAt < text.length) s = endAt;
    else if (m.index >= off) { e = m.index + m[0].trimEnd().length; break; }
    if (m[0] === '') re.lastIndex++;
  }
  return { from: from + s, to: from + Math.max(s, e) };
}
const dim = Decoration.mark({ class: 'fw-dim' });
const focusPlugin = (kind) => ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = this.build(view.state); }
  update(u) { if (u.docChanged || u.selectionSet) this.decorations = this.build(u.state); }
  build(state) {
    const { from, to } = focusRange(state, kind);
    const b = new RangeSetBuilder();
    if (from > 0) b.add(0, from, dim);
    if (to < state.doc.length) b.add(to, state.doc.length, dim);
    return b.finish();
  }
}, { decorations: (v) => v.decorations });

// Typewriter: keep the line being written in the middle of the screen.
const typewriterExt = [
  EditorState.transactionExtender.of((tr) => (tr.docChanged || tr.selection) ? { effects: EditorView.scrollIntoView(tr.newSelection.main.head, { y: 'center' }) } : null),
  EditorView.editorAttributes.of({ class: 'fw-typewriter' }),
];

// ---------- commands ----------
function wrapWith(mark) {
  return (view) => {
    const { state } = view;
    view.dispatch(state.changeByRange((r) => {
      const text = state.sliceDoc(r.from, r.to);
      const n = mark.length;
      // Already wrapped? Unwrap.
      if (state.sliceDoc(r.from - n, r.from) === mark && state.sliceDoc(r.to, r.to + n) === mark) {
        return { changes: [{ from: r.from - n, to: r.from }, { from: r.to, to: r.to + n }], range: EditorSelection.range(r.from - n, r.to - n) };
      }
      if (text.startsWith(mark) && text.endsWith(mark) && text.length >= 2 * n) {
        return { changes: { from: r.from, to: r.to, insert: text.slice(n, -n) }, range: EditorSelection.range(r.from, r.to - 2 * n) };
      }
      return { changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }], range: EditorSelection.range(r.from + n, r.to + n) };
    }));
    return true;
  };
}

// Enter: a new line (each line is a paragraph). In a list, Enter continues it; on an empty
// top-level bullet it ends the list with a blank line, so the next line isn't part of the last bullet.
function endList(view) {
  const { state } = view;
  const r = state.selection.main;
  const line = state.doc.lineAt(r.from);
  if (/^([-*+]|\d+[.)])\s*(\[[ xX]\]\s*)?$|^>\s*$/.test(line.text) && r.empty && r.from === line.to) {
    view.dispatch({ changes: { from: line.from, to: line.to, insert: '\n' }, selection: { anchor: line.from + 1 }, scrollIntoView: true, userEvent: 'input' });
    return true;
  }
  return false;
}
function lineBreak(view) {
  view.dispatch(view.state.update(view.state.replaceSelection('\n'), { scrollIntoView: true, userEvent: 'input' }));
  return true;
}

// ---------- spelling: faint underlines, suggestions, autocorrect, ;; for q ----------
// `sp` comes from Flint: { isKnown(w), suggest(w), autofix(w, {sentenceStart}), add(w), ignore(w), qfix() }
const spellRefresh = StateEffect.define();
const setSugg = StateEffect.define();
const WORD_RE = /[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'’]*(?:-[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'’]*)*/g;
const SKIP_NODES = /^(InlineCode|FencedCode|CodeBlock|URL|Autolink|WikiLink|HTMLTag|HTMLBlock|Comment|CommentBlock|LinkLabel|ProcessingInstructionBlock)$/;
// Parts of the note that aren't prose: code, links, web addresses, [[links]], HTML, frontmatter.
function skipRanges(state, from, to) {
  const out = [];
  syntaxTree(state).iterate({ from, to, enter: (n) => { if (SKIP_NODES.test(n.name)) { out.push([n.from, n.to]); return false; } if (n.name === 'Link') { const c = n.node.cursor(); let close = null; if (c.firstChild()) do { if (c.name === 'LinkMark' && state.sliceDoc(c.from, c.to) === ']') close = c.from; } while (c.nextSibling()); if (close !== null) out.push([close, n.to]); } return undefined; } });
  if (/^---\r?\n/.test(state.sliceDoc(0, 4))) { const end = state.doc.toString().indexOf('\n---', 3); out.push([0, end < 0 ? state.doc.length : end + 4]); }
  return out;
}
const inSkip = (ranges, a, b) => ranges.some(([x, y]) => a < y && b > x);
// The words of a line, without quotation marks stuck to their ends.
function* wordsIn(text, base) {
  for (const m of text.matchAll(WORD_RE)) {
    let w = m[0], start = base + m.index;
    const lead = w.match(/^['’]+/)?.[0].length || 0, trail = w.match(/['’]+$/)?.[0].length || 0;
    w = w.slice(lead, w.length - trail);
    if (!w) continue;
    if (m.index > 0 && /[#@\\/_.]/.test(text[m.index - 1])) continue; // #tags, @names, paths, file.names
    if (/[_.\\/]/.test(text[m.index + m[0].length] || '')) continue;
    yield { w, from: start + lead, to: start + lead + w.length };
  }
}
function wordAt(state, pos) {
  const line = state.doc.lineAt(pos);
  for (const x of wordsIn(line.text, line.from)) if (pos >= x.from && pos <= x.to) return x;
  return null;
}
const miss = Decoration.mark({ class: 'fw-miss' });
function spellUnderlines(sp) {
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = this.build(view); }
    update(u) { if (u.docChanged || u.viewportChanged || u.selectionSet || u.transactions.some((t) => t.effects.some((e) => e.is(spellRefresh)))) this.decorations = this.build(u.view); }
    build(view) {
      const { state } = view;
      const b = new RangeSetBuilder();
      const head = state.selection.main.empty ? state.selection.main.head : -1;
      for (const { from, to } of view.visibleRanges) {
        const skip = skipRanges(state, from, to);
        for (let pos = from; pos <= to;) {
          const line = state.doc.lineAt(pos);
          pos = line.to + 1;
          for (const x of wordsIn(line.text, line.from)) {
            if (x.to === head) continue; // still being typed
            if (inSkip(skip, x.from, x.to) || sp.isKnown(x.w)) continue;
            b.add(x.from, x.to, miss);
          }
        }
      }
      return b.finish();
    }
  }, { decorations: (v) => v.decorations });
}
// The suggestions popup for one word.
const suggField = StateField.define({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setSugg)) return e.value;
    if (!v) return v;
    if (tr.docChanged) return null;
    if (tr.selection) { const h = tr.state.selection.main.head; if (h < v.from || h > v.to) return null; }
    return v;
  },
  provide: (f) => showTooltip.from(f, (v) => (v ? { pos: v.from, above: false, strictSide: false, arrow: false, create: (view) => ({ dom: suggDom(view, v) }) } : null)),
});
let SP = null; // the speller in use (one editor at a time)
function suggDom(view, v) {
  const box = document.createElement('div');
  box.className = 'fw-sugg';
  box.setAttribute('role', 'listbox');
  box.setAttribute('aria-label', `Suggestions for ${v.word}`);
  const items = [...v.items.map((t) => ({ t, kind: 'word' })), { t: 'Add to dictionary', kind: 'add' }, { t: 'Ignore', kind: 'ignore' }];
  items.forEach((it, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `fw-sugg-${it.kind}${i === v.sel ? ' fw-sugg-on' : ''}`;
    b.textContent = it.t;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(i === v.sel));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => { e.preventDefault(); pickSugg(view, v, it); });
    box.append(b);
  });
  if (!v.items.length) { const p = document.createElement('p'); p.className = 'fw-sugg-none'; p.textContent = 'No suggestions'; box.prepend(p); }
  return box;
}
function pickSugg(view, v, it) {
  if (it.kind === 'word') view.dispatch({ changes: { from: v.from, to: v.to, insert: it.t }, selection: { anchor: v.from + it.t.length }, effects: setSugg.of(null), userEvent: 'input.spell' });
  else {
    if (it.kind === 'add') SP?.add(v.word); else SP?.ignore(v.word);
    view.dispatch({ effects: [setSugg.of(null), spellRefresh.of(null)] });
  }
  view.focus();
}
function openSugg(view, x) {
  if (!SP || !x || SP.isKnown(x.w) || inSkip(skipRanges(view.state, x.from, x.to), x.from, x.to)) return false;
  view.dispatch({ effects: setSugg.of({ from: x.from, to: x.to, word: x.w, items: SP.suggest(x.w), sel: 0 }) });
  return true;
}
const suggKeys = [
  { key: 'Mod-.', run: (view) => { const h = view.state.selection.main.head; return openSugg(view, wordAt(view.state, h) || wordAt(view.state, Math.max(0, h - 1))); } },
  { key: 'ArrowDown', run: (view) => { const v = view.state.field(suggField, false); if (!v) return false; view.dispatch({ effects: setSugg.of({ ...v, sel: Math.min(v.items.length + 1, v.sel + 1) }) }); return true; } },
  { key: 'ArrowUp', run: (view) => { const v = view.state.field(suggField, false); if (!v) return false; view.dispatch({ effects: setSugg.of({ ...v, sel: Math.max(0, v.sel - 1) }) }); return true; } },
  { key: 'Enter', run: (view) => { const v = view.state.field(suggField, false); if (!v) return false; const items = [...v.items.map((t) => ({ t, kind: 'word' })), { kind: 'add' }, { kind: 'ignore' }]; pickSugg(view, v, items[v.sel]); return true; } },
  { key: 'Escape', run: (view) => { const v = view.state.field(suggField, false); if (!v) return false; view.dispatch({ effects: setSugg.of(null) }); return true; } },
];
// Autocorrect when a word is finished (a space, punctuation or a new line typed after it),
// plus Backspace right after a correction to undo it, and ;; for q / :: for Q.
const BOUNDARY = /^[\s.,;:!?)\]}"”…—–]/;
function spellTyping(sp) {
  let lastFix = null;
  return [
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      if (u.transactions.some((t) => t.isUserEvent('input.autocorrect'))) return;
      lastFix = null;
      if (!u.transactions.some((t) => t.isUserEvent('input'))) return;
      let at = -1, ins = '';
      u.changes.iterChanges((fA, tA, fB, tB, text) => { ins = text.toString(); at = fB; });
      if (at < 0 || !BOUNDARY.test(ins) || ins.length > 8) return;
      const state = u.state;
      const line = state.doc.lineAt(at);
      const before = line.text.slice(0, at - line.from);
      const m = /[A-Za-z\u00C0-\u024F'’-]+$/.exec(before);
      if (!m) return;
      let word = m[0].replace(/^['’-]+/, '');
      const trail = word.match(/['’]+$/)?.[0].length || 0;
      word = word.slice(0, word.length - trail);
      if (!word) return;
      const to = at - trail, from = to - word.length;
      if (inSkip(skipRanges(state, line.from, line.to), from, to)) return;
      if (from > line.from && /[#@\\/_.]/.test(state.sliceDoc(from - 1, from))) return;
      const pre = state.sliceDoc(line.from, from);
      const sentenceStart = !pre.trim() || /([.!?]["'”’)\]]*\s+|^\s*([-*+]|\d+[.)])\s+|^#+\s+|^>\s*)$/.test(pre);
      const fixed = sp.autofix(word, { sentenceStart });
      if (!fixed || fixed === word) return;
      const view = u.view;
      queueMicrotask(() => {
        if (view.state.sliceDoc(from, to) !== word) return;
        view.dispatch({ changes: { from, to, insert: fixed }, userEvent: 'input.autocorrect', annotations: Transaction.addToHistory.of(true) });
        const end = at + ins.length + (fixed.length - word.length);
        lastFix = { from, to: from + fixed.length, word, fixed, end };
      });
    }),
    Prec.highest(keymap.of([{ key: 'Backspace', run: (view) => {
      const f = lastFix;
      const sel = view.state.selection.main;
      if (!f || !sel.empty || sel.head !== f.end || view.state.sliceDoc(f.from, f.to) !== f.fixed) return false;
      lastFix = null;
      sp.ignore(f.word);
      view.dispatch({ changes: { from: f.from, to: f.end, insert: f.word }, selection: { anchor: f.from + f.word.length }, userEvent: 'delete.autocorrect' });
      return true;
    } }])),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (!sp.qfix() || from !== to || (text !== ';' && text !== ':')) return false;
      if (view.state.sliceDoc(from - 1, from) !== text) return false;
      const q = text === ';' ? 'q' : 'Q';
      view.dispatch({ changes: { from: from - 1, to, insert: q }, selection: { anchor: from }, userEvent: 'input.type' });
      return true;
    }),
  ];
}
function spellExt(sp) {
  SP = sp;
  if (!sp) return [EditorView.contentAttributes.of({ spellcheck: 'true' })];
  return [
    EditorView.contentAttributes.of({ spellcheck: 'false' }),
    spellUnderlines(sp),
    suggField,
    Prec.highest(keymap.of(suggKeys)),
    spellTyping(sp),
    EditorView.domEventHandlers({
      click(e, view) {
        if (e.ctrlKey || e.metaKey || !(e.target instanceof Element) || !e.target.closest('.fw-miss')) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos == null) return false;
        return openSugg(view, wordAt(view.state, pos));
      },
    }),
  ];
}

// ---------- the editor ----------
export function create({ parent, doc = '', cursor = 'end', focus = 'off', typewriter = false, spell = null, onChange, onEscape, onLink, onToggleFocus }) {
  const focusC = new Compartment(), typeC = new Compartment(), spellC = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor: cursor === 'end' ? doc.length : 0 },
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        indentUnit.of('    '),
        markdown({ base: markdownLanguage, extensions: [Highlight, WikiLink], addKeymap: true }),
        search({ top: true }),
        preview,
        focusC.of(focus !== 'off' ? focusPlugin(focus) : []),
        typeC.of(typewriter ? typewriterExt : []),
        EditorView.contentAttributes.of({ autocorrect: 'on', autocapitalize: 'sentences', 'aria-label': 'Note text' }),
        spellC.of(spellExt(spell)),
        Prec.highest(keymap.of([
          { key: 'Enter', run: endList },
          { key: 'Shift-Enter', run: lineBreak },
          { key: 'Mod-b', run: wrapWith('**') },
          { key: 'Mod-i', run: wrapWith('*') },
          { key: 'Mod-Shift-f', run: () => { onToggleFocus?.(); return true; } },
          { key: 'Mod-f', run: openSearchPanel },
          { key: 'Escape', run: (v) => { if (v.dom.querySelector('.cm-search')) return false; onEscape?.(); return true; } },
        ])),
        keymap.of([...markdownKeymap, ...searchKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
        // Ctrl+Shift+F (focus) must win over Ctrl+F (find), however the keyboard reports Shift.
        Prec.highest(EditorView.domEventHandlers({
          keydown(e) {
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') { e.preventDefault(); onToggleFocus?.(); return true; }
            return false;
          },
        })),
        EditorView.updateListener.of((u) => { if (u.docChanged) onChange?.(u.state.doc.toString()); }),
        EditorView.domEventHandlers({
          mousedown(e, v) {
            if (!(e.ctrlKey || e.metaKey) || !onLink) return false;
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            if (pos == null) return false;
            let node = syntaxTree(v.state).resolveInner(pos, 1);
            while (node && node.name !== 'WikiLink' && node.name !== 'Link') node = node.parent;
            if (!node) return false;
            const text = v.state.sliceDoc(node.from, node.to);
            const m = node.name === 'WikiLink' ? /\[\[([^\]|#]+)/.exec(text) : /\]\(([^)\s]+)/.exec(text);
            if (!m) return false;
            e.preventDefault();
            onLink(m[1], node.name === 'WikiLink');
            return true;
          },
        }),
      ],
    }),
  });
  if (cursor === 'end') requestAnimationFrame(() => view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: typewriter ? 'center' : 'end' }) }));
  return {
    view,
    getDoc: () => view.state.doc.toString(),
    setDoc(text) {
      // Replace the text (another device changed it) while keeping the cursor nearby.
      const head = Math.min(view.state.selection.main.head, text.length);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: head } });
    },
    // Spelling changed (dictionary loaded, a word added, settings): redraw the underlines.
    refreshSpell() { view.dispatch({ effects: spellRefresh.of(null) }); },
    setOptions({ focus: f, typewriter: tw, spell: spl }) {
      const effects = [];
      if (spl !== undefined) effects.push(spellC.reconfigure(spellExt(spl)));
      if (f !== undefined) effects.push(focusC.reconfigure(f !== 'off' ? focusPlugin(f) : []));
      if (tw !== undefined) effects.push(typeC.reconfigure(tw ? typewriterExt : []));
      view.dispatch({ effects });
    },
    focus: () => view.focus(),
    // Finish any word the keyboard is still composing, so it's part of the text.
    commit() { if (view.composing) { view.contentDOM.blur(); } return view.state.doc.toString(); },
    destroy: () => view.destroy(),
  };
}
