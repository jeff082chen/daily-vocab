// Which cards to review today, and the headline figures. Pure functions over the cached cards.

// A card is due for review today if it was introduced before today, is due, is not paused or archived,
// and has not been graded today already.
export function isDueToday(card, today) {
  return card.introduced_on < today && card.due <= today && !card.suspended && !card.archived
    && card.last_review !== today;
}

// Most overdue first; among equally due cards the one most likely forgotten first.
export function buildQueue(cards, today) {
  return cards.filter((c) => isDueToday(c, today))
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : (a.retrievability ?? 0) - (b.retrievability ?? 0)
      || (a.word_id < b.word_id ? -1 : 1)))
    .map((c) => c.word_id);
}

export const isKnown = (card) => !!(card.known || card.manual_known);

export function figures(cards, today, left) {
  const active = cards.filter((c) => !c.archived);
  const known = active.filter(isKnown).length;
  return {
    left,
    learning: active.length - known,
    known,
    leeches: active.filter((c) => c.suspended).length,
    overdue: active.filter((c) => c.due < today && !c.suspended && c.introduced_on < today).length,
  };
}

// Keep the completed prefix for progress and undo. Never carry an answer or hint to another card.
export function reconcileQueue(state) {
  const due = buildQueue([...state.cards.values()], state.today);
  const before = state.queue || [];
  const current = before[state.qi];
  const remaining = new Set(due);
  const done = before.slice(0, state.qi).filter(id => !remaining.has(id));
  const tail = before.slice(state.qi).filter(id => remaining.delete(id));
  state.queue = [...done, ...tail, ...remaining];
  state.qi = done.length;
  if (current !== state.queue[state.qi]) {
    state.revealed = false;
    state.hint = -1;
  }
}
