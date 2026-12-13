// Flint – Write spelling: a US English dictionary (with Bible names and vocabulary),
// suggestions, Word-style autocorrect, and the missing-Q fix for a keyboard whose Q key is broken.
// Everything runs on the device, offline.

const LETTERS = "abcdefghijklmnopqrstuvwxyz'";
// Keys next to each other on a QWERTY keyboard (a slip to a neighbour is the likeliest typo).
const NEAR = {
  q: 'wa', w: 'qase', e: 'wsdr', r: 'edft', t: 'rfgy', y: 'tghu', u: 'yhji', i: 'ujko', o: 'iklp', p: 'ol',
  a: 'qwsz', s: 'awedxz', d: 'serfcx', f: 'drtgvc', g: 'ftyhbv', h: 'gyujnb', j: 'huikmn', k: 'jiolm', l: 'kop',
  z: 'asx', x: 'zsdc', c: 'xdfv', v: 'cfgb', b: 'vghn', n: 'bhjm', m: 'njk',
};

// Well-known slips corrected straight away, as Word does.
const SLIPS = {
  teh: 'the', hte: 'the', tehm: 'them', tehn: 'then', thier: 'their', theri: 'their', taht: 'that', thsi: 'this', tihs: 'this', adn: 'and', nad: 'and',
  wiht: 'with', whit: 'with', fo: 'of', ot: 'to', si: 'is', ti: 'it', fro: 'for', fomr: 'from', form_: '', jsut: 'just', becuase: 'because', becasue: 'because', beacuse: 'because', becaues: 'because',
  recieve: 'receive', recieved: 'received', recieves: 'receives', reciept: 'receipt', beleive: 'believe', beleived: 'believed', beleif: 'belief', acheive: 'achieve', acheived: 'achieved',
  seperate: 'separate', seperated: 'separated', seperately: 'separately', definately: 'definitely', definatly: 'definitely', defintely: 'definitely', occured: 'occurred', occurence: 'occurrence', occuring: 'occurring', ocurred: 'occurred',
  untill: 'until', wich: 'which', whcih: 'which', alot: 'a lot', allready: 'already', arguement: 'argument', accomodate: 'accommodate', acommodate: 'accommodate', adress: 'address', agressive: 'aggressive',
  apparantly: 'apparently', appearence: 'appearance', basicly: 'basically', begining: 'beginning', beleiver: 'believer', calender: 'calendar', catagory: 'category', cemetary: 'cemetery', comming: 'coming', commited: 'committed',
  completly: 'completely', concious: 'conscious', curiousity: 'curiosity', decieve: 'deceive', decieved: 'deceived', dissapoint: 'disappoint', dissapointed: 'disappointed', embarass: 'embarrass', embarassed: 'embarrassed', enviroment: 'environment',
  existance: 'existence', experiance: 'experience', familar: 'familiar', finaly: 'finally', foriegn: 'foreign', freind: 'friend', freinds: 'friends', goverment: 'government', gaurd: 'guard', happend: 'happened',
  harrass: 'harass', heighth: 'height', humourous: 'humorous', immediatly: 'immediately', independant: 'independent', interupt: 'interrupt', knowlege: 'knowledge', liason: 'liaison', libary: 'library', lisence: 'license',
  maintainance: 'maintenance', millenium: 'millennium', mispell: 'misspell', neccessary: 'necessary', necesary: 'necessary', noticable: 'noticeable', ocassion: 'occasion', occassion: 'occasion', persistant: 'persistent', posession: 'possession',
  prefered: 'preferred', priviledge: 'privilege', probaly: 'probably', publically: 'publicly', realy: 'really', reccomend: 'recommend', recomend: 'recommend', refered: 'referred', relevent: 'relevant', religous: 'religious',
  remeber: 'remember', repitition: 'repetition', resistence: 'resistance', rythm: 'rhythm', sieze: 'seize', similiar: 'similar', sincerly: 'sincerely', speach: 'speech', succesful: 'successful', successfull: 'successful',
  suprise: 'surprise', suprised: 'surprised', tendancy: 'tendency', tommorow: 'tomorrow', tomorow: 'tomorrow', tounge: 'tongue', truely: 'truly', twelth: 'twelfth', tyrany: 'tyranny', unfortunatly: 'unfortunately',
  usualy: 'usually', vaccum: 'vacuum', wierd: 'weird', wether: 'whether', writting: 'writing', writen: 'written', youself: 'yourself', yuor: 'your', yoru: 'your', thru_: '',
  gospal: 'gospel', diciple: 'disciple', diciples: 'disciples', desciple: 'disciple', desciples: 'disciples', phariseee: 'Pharisee', pharasee: 'Pharisee', pharasees: 'Pharisees', sabath: 'Sabbath', annointed: 'anointed', annoint: 'anoint',
  prophesy_: '', diety: 'deity', heirarchy: 'hierarchy', sacrafice: 'sacrifice', sacrafices: 'sacrifices', sacrifical: 'sacrificial', reconcilation: 'reconciliation', rightousness: 'righteousness', righteouness: 'righteousness', repentence: 'repentance',
  // contractions typed without the apostrophe
  dont: "don't", didnt: "didn't", doesnt: "doesn't", isnt: "isn't", wasnt: "wasn't", werent: "weren't", arent: "aren't", wouldnt: "wouldn't", couldnt: "couldn't", shouldnt: "shouldn't",
  havent: "haven't", hasnt: "hasn't", hadnt: "hadn't", mustnt: "mustn't", neednt: "needn't", im: "I'm", ive: "I've", youre: "you're", youve: "you've", theyre: "they're", theyve: "they've",
  thats: "that's", whats: "what's", theres: "there's", heres: "here's", wouldve: "would've", couldve: "could've", shouldve: "should've", lets_: '', i: 'I', "i'm": "I'm", "i've": "I've", "i'll": "I'll", "i'd": "I'd",
};
for (const k of Object.keys(SLIPS)) if (!SLIPS[k]) delete SLIPS[k];

const S = { dict: null, user: new Set(), vault: new Map(), ignored: new Set(), loading: null };
// Straight apostrophes for lookups; quotation marks around a word aren't part of it.
const norm = (w) => w.replace(/[’‘]/g, "'").replace(/^'+|'+$/g, '');
// Give the result the same apostrophe style the person typed (I’m stays curly).
const sameQuotes = (typed, out) => (/[’]/.test(typed) ? out.replace(/'/g, '’') : out);
export const TUNE = { weight: 0.6, gap: 6, maxTier: 55, single: 30 };

export function ready() {
  if (S.dict) return Promise.resolve();
  if (!S.loading) {
    S.loading = fetch('dict/en-us.txt').then((r) => { if (!r.ok) throw new Error('dictionary'); return r.text(); }).then((txt) => {
      const dict = new Map();
      let tier = 60;
      for (const line of txt.split('\n')) {
        if (!line || line[0] === '#') continue;
        if (line[0] === '@') { tier = Number(line.slice(1)); continue; }
        const k = line.toLowerCase();
        const prev = dict.get(k);
        // Keep the commonest tier; remember a capitalised spelling for names (John, Jerusalem).
        if (!prev) dict.set(k, { t: tier, w: line === k ? null : line });
        else { if (tier < prev.t) prev.t = tier; if (line === k) prev.w = null; }
      }
      S.dict = dict;
    }).catch((e) => { S.loading = null; throw e; });
  }
  return S.loading;
}
export const isReady = () => !!S.dict;

// Words the person added (synced) and words to leave alone on this device.
export function setUserWords(words) { S.user = new Set([...words].map((w) => norm(w).toLowerCase())); }
export function ignore(word) { S.ignored.add(norm(word).toLowerCase()); }

// Words used a few times in the vault count as correct, and rank higher in suggestions.
export function learnVault(texts, minCount = 3) {
  const counts = new Map();
  for (const t of texts) countWords(t, counts);
  keepVault(counts, minCount);
}
export async function learnVaultSlowly(texts, minCount = 3) {
  const counts = new Map();
  for (let i = 0; i < texts.length; i++) {
    countWords(texts[i], counts);
    if (i % 40 === 39) await new Promise((r) => setTimeout(r, 0));
  }
  keepVault(counts, minCount);
}
function keepVault(counts, minCount) {
  const vault = new Map();
  for (const [k, c] of counts) if (c >= minCount) vault.set(k, c);
  S.vault = vault;
}
function countWords(t, counts) {
  {
    const clean = t.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/\[\[[^\]]*\]\]/g, ' ').replace(/\]\([^)]*\)/g, ']');
    for (const m of clean.matchAll(/[A-Za-z][A-Za-z'’]*[A-Za-z]/g)) {
      const k = norm(m[0]).toLowerCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    }
  }
}

const entry = (k) => S.dict?.get(k);
function knownLower(k) {
  if (!k) return false;
  if (S.dict.has(k) || S.user.has(k) || S.vault.has(k) || S.ignored.has(k)) return true;
  if (k.endsWith("'s") || k.endsWith("s'")) return knownLower(k.endsWith("'s") ? k.slice(0, -2) : k.slice(0, -1));
  return false;
}
// Is this word spelled correctly? Unknown while the dictionary loads (nothing gets underlined).
export function isKnown(word) {
  if (!S.dict) return true;
  const w = norm(word);
  if (w.length < 2 && w.toLowerCase() !== 'i') return true;
  if (/\d/.test(w)) return true;
  if (w.length <= 6 && w === w.toUpperCase() && /[A-Z]{2}/.test(w)) return true; // acronyms: NIV, ESV, CL
  if (w.includes('-')) return w.split('-').every((p) => !p || isKnown(p));
  return knownLower(w.toLowerCase());
}

// Every word one change away: a letter dropped, added, swapped with its neighbour, or replaced.
function edits1(w) {
  const out = [];
  for (let i = 0; i <= w.length; i++) {
    const a = w.slice(0, i), b = w.slice(i);
    if (b) out.push([a + b.slice(1), 'del', i]);
    if (b.length > 1) out.push([a + b[1] + b[0] + b.slice(2), 'swap', i]);
    for (const c of LETTERS) {
      if (b && c !== b[0]) out.push([a + c + b.slice(1), 'rep', i, c, b[0]]);
      out.push([a + c + b, 'ins', i, c]);
    }
  }
  return out;
}
function cost(kind, pos, c, orig, w) {
  let s = kind === 'swap' ? 1 : kind === 'rep' ? (NEAR[orig]?.includes(c) ? 3 : 9) : kind === 'del' ? 5 : 'aeiou'.includes(c) ? 4 : 6;
  // A doubled letter typed once, or a letter typed twice, is the commonest slip of all.
  if (kind === 'del' && w && (w[pos] === w[pos - 1] || w[pos] === w[pos + 1])) s = 2;
  if (kind === 'ins' && w && (c === w[pos - 1] || c === w[pos])) s = 2;
  if (pos === 0 && kind !== 'swap') s += 8; // the first letter is usually typed right
  return s;
}
// The score of a candidate word: lower is likelier.
function score(k, base) {
  const e = entry(k);
  let t = e ? e.t : 55;
  if (S.vault.has(k)) t = Math.min(t, 20) - Math.min(15, S.vault.get(k));
  if (S.user.has(k)) t = Math.min(t, 15);
  return base + t * TUNE.weight;
}
function display(k) { return entry(k)?.w || k; }
// Match the capitalisation of what was typed: Teh → The, TEH → THE.
function matchCase(typed, word) {
  if (/[A-Z]/.test(word)) return word; // names keep their own capitals
  if (typed.length > 1 && typed === typed.toUpperCase()) return word.toUpperCase();
  if (typed[0] === typed[0].toUpperCase() && typed[0] !== typed[0].toLowerCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}

// The missing-Q fix: put a q (or two) back where the word becomes a real word.
function qCandidates(k) {
  const out = [];
  for (let i = 0; i <= k.length; i++) {
    const c = k.slice(0, i) + 'q' + k.slice(i);
    if (knownLower(c)) out.push(c);
  }
  if (!out.length && k.length > 3) {
    for (let i = 0; i <= k.length; i++) for (let j = i + 1; j <= k.length + 1; j++) {
      const one = k.slice(0, i) + 'q' + k.slice(i);
      const c = one.slice(0, j) + 'q' + one.slice(j);
      if (knownLower(c)) out.push(c);
    }
  }
  return [...new Set(out)];
}

// Suggestions for a misspelled word, best first.
export function suggest(word, { qfix = false, max = 6 } = {}) {
  if (!S.dict) return [];
  const typed = norm(word);
  const k = typed.toLowerCase();
  const seen = new Map();
  const put = (c, s) => { if (c !== k && (!seen.has(c) || seen.get(c) > s)) seen.set(c, s); };
  if (SLIPS[k]) put(SLIPS[k].toLowerCase(), -50);
  if (qfix) for (const c of qCandidates(k)) put(c, score(c, -20));
  const e1 = edits1(k);
  for (const [c, kind, pos, ch, orig] of e1) if (knownLower(c)) put(c, score(c, cost(kind, pos, ch, orig, k)));
  if (seen.size < 3 && k.length >= 3 && k.length <= 12) {
    for (const [c1] of e1) {
      if (c1.length < 2) continue;
      for (const [c2, kind] of edits1(c1)) if (S.dict.has(c2) && !seen.has(c2)) put(c2, score(c2, 14 + (kind === 'swap' ? 0 : 2)));
    }
  }
  return [...seen.entries()].sort((a, b) => a[1] - b[1]).slice(0, max).map(([c]) => matchCase(typed, SLIPS[k] && SLIPS[k].toLowerCase() === c ? SLIPS[k] : display(c)));
}

// What autocorrect should change a just-finished word to, or null to leave it.
//   level: 'auto' (like Word) or 'underline' (never change); qfix: the missing-Q fix is on.
export function autofix(word, opts = {}) {
  const out = autofixRaw(word, opts);
  if (!out) return null;
  const fixed = sameQuotes(word, out);
  return fixed === word || norm(fixed) === norm(word) ? null : fixed;
}
function autofixRaw(word, { level = 'auto', qfix = false, sentenceStart = false } = {}) {
  if (!S.dict) return null;
  const typed = norm(word);
  const k = typed.toLowerCase();
  if (S.ignored.has(k)) return null;
  // The missing-Q fix runs even when autocorrect is off, and only for words that aren't real words.
  if (qfix && !isKnown(typed) && !k.includes('q')) {
    const qs = qCandidates(k).sort((a, b) => score(a, 0) - score(b, 0));
    if (qs.length === 1 || (qs.length > 1 && score(qs[1], 0) - score(qs[0], 0) >= 8)) return qCase(typed, display(qs[0]));
  }
  if (level !== 'auto') return null;
  if (SLIPS[k] && (k !== 'i' || typed === 'i')) return matchCase(typed, SLIPS[k]);
  if (isKnown(typed)) return null;
  if (k.length < 4) return null;
  // A capitalised word in mid-sentence is probably a name: leave it to the underline.
  if (!sentenceStart && /^[A-Z]/.test(typed)) return null;
  const cands = [];
  for (const [c, kind, pos, ch, orig] of edits1(k)) if (S.dict.has(c) && !cands.some((x) => x[0] === c)) cands.push([c, score(c, cost(kind, pos, ch, orig, k)), entry(c).t]);
  if (!cands.length) return null;
  cands.sort((a, b) => a[1] - b[1]);
  const [best, s1, t1] = cands[0];
  if (t1 > TUNE.maxTier) return null; // only into everyday words
  // Only one real word is a single slip away: take it if the word is long enough to be sure.
  const clear = cands.length === 1 ? (s1 <= TUNE.single || k.length >= 6) : cands[1][1] - s1 >= TUNE.gap;
  return clear ? matchCase(typed, display(best)) : null;
}
// Capitals for the Q fix: uestion → question, Uestion → Question, UESTION → QUESTION.
function qCase(typed, word) {
  if (/[A-Z]/.test(word)) return word;
  if (typed.length > 1 && typed === typed.toUpperCase()) return word.toUpperCase();
  if (/^[A-Z]/.test(typed)) return word[0].toUpperCase() + word.slice(1);
  return word;
}
