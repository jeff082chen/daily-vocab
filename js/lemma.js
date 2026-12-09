// Finds words the member has already met inside a passage (R39). Matching uses common inflections only
// (-s, -es, -ed, -ing, -er, -est and their spelling changes), so irregular forms can be missed.

const VOWEL = /[aeiou]/;

// Surface forms of one English word, lower case. Over-generating is harmless: a form only matters if it
// occurs in the passage.
export function wordForms(word) {
  const w = word.toLowerCase();
  const out = new Set([w, w + 's', w + 'es', w + 'ed', w + 'ing', w + 'er', w + 'est']);
  if (w.endsWith('e')) {
    const stem = w.slice(0, -1);
    for (const x of ['d', 's', 'r', 'st']) out.add(w + x);
    out.add(stem + 'ing');
  }
  if (/[^aeiou]y$/.test(w)) {
    const stem = w.slice(0, -1);
    for (const x of ['ies', 'ied', 'ier', 'iest']) out.add(stem + x);
  }
  // Consonant-vowel-consonant endings double the consonant: stop -> stopped, regret -> regretting.
  if (/[^aeiou][aeiou][bdfgklmnprtvz]$/.test(w) && VOWEL.test(w)) {
    const last = w.at(-1);
    for (const x of ['ed', 'ing', 'er', 'est']) out.add(w + last + x);
  }
  if (w.endsWith('ie')) out.add(w.slice(0, -2) + 'ying');
  if (w.endsWith('c')) { out.add(w + 'ked'); out.add(w + 'king'); }
  return out;
}

// Forms of a headword that may be a phrase ("rock the boat", "take stock"): only the first word inflects.
export function headwordForms(headword) {
  const parts = String(headword || '').trim().toLowerCase().split(/[\s-]+/).filter(Boolean);
  if (!parts.length) return [];
  const rest = parts.slice(1);
  return [...wordForms(parts[0])].map((f) => [f, ...rest]);
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s) => s.toLowerCase().replace(/[\s-]+/g, ' ').trim();

// entries: [{ id, word }]. Returns a matcher with find(text) -> [{ start, end, id }] and idOf(phrase).
export function buildMatcher(entries) {
  const byForm = new Map();
  for (const e of entries) {
    for (const f of headwordForms(e.word)) {
      const key = f.join(' ');
      if (!byForm.has(key)) byForm.set(key, e.id);
    }
  }
  const keys = [...byForm.keys()].sort((a, b) => b.length - a.length);
  const re = keys.length
    ? new RegExp(`(?<![A-Za-z])(?:${keys.map((k) => k.split(' ').map(escRe).join('[\\s-]+')).join('|')})(?![A-Za-z])`, 'gi')
    : null;
  return {
    idOf: (phrase) => byForm.get(norm(phrase)) ?? null,
    find(text) {
      if (!re) return [];
      const out = [];
      for (const m of String(text).matchAll(re)) {
        const id = byForm.get(norm(m[0]));
        if (id != null) out.push({ start: m.index, end: m.index + m[0].length, id });
      }
      return out;
    },
  };
}

// Splits a passage into segments: { text, target, id }. **Marked** words are targets; other words the
// member has met get their id; everything else is plain text.
export function annotate(text, matcher) {
  const segs = [];
  const parts = String(text ?? '').split(/\*\*(.+?)\*\*/);
  parts.forEach((part, i) => {
    if (!part) return;
    if (i % 2 === 1) { segs.push({ text: part, target: true, id: matcher.idOf(part) ?? matcher.find(part)[0]?.id ?? null }); return; }
    let at = 0;
    for (const m of matcher.find(part)) {
      if (m.start > at) segs.push({ text: part.slice(at, m.start), target: false, id: null });
      segs.push({ text: part.slice(m.start, m.end), target: false, id: m.id });
      at = m.end;
    }
    if (at < part.length) segs.push({ text: part.slice(at), target: false, id: null });
  });
  return segs;
}
