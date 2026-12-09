// Everything that talks to Supabase. Views never call the client directly.
import { SB_URL, SB_KEY } from './config.js';

let sb = null;

export function init(onSession) {
  if (!window.supabase) return false;
  sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  sb.auth.onAuthStateChange((_event, session) => onSession(session));
  return true;
}

const must = ({ data, error }) => { if (error) throw error; return data; };

export const signIn = (email, password) => sb.auth.signInWithPassword({ email, password });
export const signOut = () => sb.auth.signOut();

// Adds today's new words for the signed-in user (idempotent), then loads everything the app shows.
export async function loadAll() {
  must(await sb.rpc('start_todays_words'));
  const [words, cards, days] = await Promise.all([
    sb.from('words').select('*'),
    sb.from('my_cards').select('*'),
    sb.from('days').select('*').order('date', { ascending: false }).limit(30),
  ]);
  return { words: must(words), cards: must(cards), days: must(days) };
}

// Records one event (grade, known, relearn, archive, unarchive) and returns the card as it now stands.
export async function recordEvent(ev) {
  const rows = must(await sb.rpc('record_event', {
    p_id: ev.id, p_word: ev.word_id, p_kind: ev.kind, p_grade: ev.grade ?? null,
    p_hinted: !!ev.hinted, p_at: ev.at,
  }));
  if (!rows || !rows.length) throw new Error('no card');
  return rows[0];
}

export async function undoEvent(id) {
  const rows = must(await sb.rpc('undo_event', { p_id: id }));
  return rows && rows[0];
}
