// Sentence comprehension items for the reading view (R43). One three-choice question per target word:
// the member reads the original sentence and picks the Chinese rendering of the part that word carries.
// Answers stay in memory on this device and never create review events.

const BLANK = /(?:＿|_){2,}/;

// Valid items of a lesson, linked to the shared word they test and ordered by where that word first
// appears in the passage (targets: annotate() segments with target=true). wordOf maps a word id to its word.
// Items for words outside the lesson, repeated words and malformed items are dropped.
export function lessonItems(day, wordOf, targets = []) {
  if (!Array.isArray(day?.comprehension)) return [];
  const bySlug = new Map();
  for (const id of [...(day.new_words || []), ...(day.weak || [])]) {
    const w = wordOf(id);
    if (w?.slug && !bySlug.has(w.slug)) bySlug.set(w.slug, w);
  }
  const firstAt = new Map();
  targets.forEach((s, i) => { if (s.id && !firstAt.has(s.id)) firstAt.set(s.id, i); });
  const seen = new Set();
  const items = [];
  for (const q of day.comprehension) {
    if (!q || typeof q !== 'object') continue;
    const w = bySlug.get(q.slug);
    const text = [q.sentence, q.stem, q.answer];
    if (!w || seen.has(w.id) || text.some(s => typeof s !== 'string' || !s.trim())) continue;
    if (!BLANK.test(q.stem) || !Array.isArray(q.distractors)) continue;
    const wrong = q.distractors.filter(s => typeof s === 'string' && s.trim() && s.trim() !== q.answer.trim());
    if (wrong.length < 2 || wrong[0].trim() === wrong[1].trim()) continue;
    seen.add(w.id);
    items.push({ wordId: w.id, sentence: q.sentence, stem: q.stem, answer: q.answer, wrong: wrong.slice(0, 2),
      why: typeof q.why === 'string' ? q.why : '' });
  }
  const at = (it) => firstAt.has(it.wordId) ? firstAt.get(it.wordId) : Infinity;
  return items.map((it, i) => [it, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([it]) => it);
}

// The three options in a fresh random order. The model never decides where the answer goes.
export function shuffled(item, random = Math.random) {
  const out = [item.answer, ...item.wrong];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Splits a stem into text and blanks. With fill, the blanks take the option's parts: an option written
// as "假借…之名" fills two blanks; a one-part option fills a single blank. Returns [{text}|{blank, fill}].
export function stemParts(stem, fill) {
  const pieces = String(stem).split(BLANK);
  const blanks = pieces.length - 1;
  let parts = null;
  if (fill != null) {
    const split = String(fill).split('…');
    parts = split.length === blanks ? split : blanks === 1 ? [String(fill)] : null;
  }
  const out = [];
  pieces.forEach((text, i) => {
    if (text) out.push({ text });
    if (i < blanks) out.push({ blank: true, fill: parts ? parts[i] : null });
  });
  return out;
}

export function score(items, picks) {
  let answered = 0, correct = 0;
  items.forEach((it, i) => {
    if (!picks.has(i)) return;
    answered++;
    if (picks.get(i) === it.answer) correct++;
  });
  return { answered, correct, total: items.length, done: items.length > 0 && answered === items.length };
}
