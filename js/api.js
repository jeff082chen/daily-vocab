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

// Starts today's new words for the signed-in user (idempotent), then loads everything the app shows.
export async function loadAll() {
  must(await sb.rpc('start_todays_words'));
  const plan = must(await sb.rpc('today_plan'));
  const [words, cards, days, requests, feedback] = await Promise.all([
    sb.from('words').select('*'),
    sb.from('my_cards').select('*'),
    sb.from('days').select('*').order('date', { ascending: false }).limit(30),
    sb.from('word_requests').select('*').order('created_at', { ascending: false }),
    sb.from('word_feedback').select('word_id,kind'),
  ]);
  return { plan, words: must(words), cards: must(cards), days: must(days), requests: must(requests),
    feedback: must(feedback) };
}

// Today's intake: extra words on top of the automatic amount, or skip today (R11). Returns the new plan.
export const setIntake = async ({ extra = null, skip = null }) =>
  must(await sb.rpc('set_intake', { p_extra: extra, p_skip: skip }));

// Self-added words (R13-R17).
export const addWord = async ({ input, sentence, url, note }) =>
  must(await sb.rpc('add_word', { p_input: input, p_sentence: sentence || null, p_url: url || null, p_note: note || null }));

export async function updateRequest(id, { input, sentence, url, note }) {
  const rows = must(await sb.from('word_requests')
    .update({ input, sentence: sentence || null, url: url || null, note: note || null, status: 'pending',
      updated_at: new Date().toISOString() })
    .eq('id', id).select());
  if (!rows.length) throw new Error('這個字已經處理完成，無法修改');
  return rows[0];
}

export const deleteRequest = async (id) => must(await sb.from('word_requests').delete().eq('id', id));

// Material feedback (R38): kind is 'too_easy' or 'too_obscure'; null withdraws it.
export async function setFeedback(wordId, kind) {
  must(await sb.from('word_feedback').delete().eq('word_id', wordId));
  if (kind) must(await sb.from('word_feedback').insert({ word_id: wordId, kind }));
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
