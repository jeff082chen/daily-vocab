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
export const ready = () => !!sb;
export const coverTopic = () => sb?.rpc('latest_lesson_topic');
// Refreshes an expired session if the network allows; null when signed out.
export const currentSession = async () => (await sb.auth.getSession()).data.session;

// Read through PostgREST's row ceiling. Count and unique keys catch partial or shifted pages.
export async function allRows(query, key, size = 500) {
  const rows = [], ids = new Set();
  let total;
  do {
    const result = await query().order(key).range(rows.length, rows.length + size - 1);
    const page = must(result);
    total ??= result.count;
    if (!Number.isInteger(total) || result.count !== total || (!page.length && rows.length < total))
      throw new Error('資料筆數已變動，請重新整理');
    for (const row of page) {
      if (row[key] == null || ids.has(row[key])) throw new Error('資料缺少識別碼或重複');
      ids.add(row[key]);
      rows.push(row);
    }
  } while (rows.length < total);
  if (rows.length !== total) throw new Error('資料筆數不一致');
  return rows;
}

const read = (table, key, fields = '*') =>
  allRows(() => sb.from(table).select(fields, { count: 'exact' }), key);

// Starts today's new words for the signed-in user (idempotent), then loads everything the app shows.
export async function loadAll() {
  must(await sb.rpc('start_todays_words'));
  const plan = must(await sb.rpc('today_plan'));
  const [words, cards, days, requests, feedback, settings] = await Promise.all([
    read('words', 'id'),
    read('my_cards', 'word_id'),
    sb.from('days').select('*').order('date', { ascending: false }).limit(30),
    read('word_requests', 'id'),
    read('word_feedback', 'word_id', 'word_id,kind'),
    sb.from('user_settings').select('*').maybeSingle(),
  ]);
  const lessons = must(days);
  const ids = new Set(words.map(w => w.id));
  if (cards.some(c => !ids.has(c.word_id)) || lessons.some(d => !Array.isArray(d.new_words)
    || d.new_words.some(id => !ids.has(id)))) throw new Error('教材不完整，請重新整理');
  return { plan, words, cards, days: lessons, requests, feedback, settings: must(settings) };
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
export async function setFeedback(wordId, kind, previous) {
  const table = sb.from('word_feedback');
  // UPDATE is granted only on kind and created_at. Do not delete the old vote before a replacement.
  const query = !kind ? table.delete().eq('word_id', wordId)
    : previous ? table.update({ kind, created_at: new Date().toISOString() }).eq('word_id', wordId)
      : table.insert({ word_id: wordId, kind });
  const rows = must(await query.select('word_id'));
  if (rows.length !== 1) throw new Error('回饋已變動，請重新整理');
}

// Records one event (grade, known, relearn, archive, unarchive) and returns the card as it now stands.
export async function recordEvent(ev) {
  const rows = must(await sb.rpc('record_event', {
    p_id: ev.id, p_word: ev.word_id, p_kind: ev.kind, p_grade: ev.grade ?? null,
    p_hinted: !!ev.hinted, p_at: ev.at,
  }));
  return rows && rows.length ? rows[0] : null;
}

export async function undoEvent(id) {
  const rows = must(await sb.rpc('undo_event', { p_id: id }));
  return rows && rows[0];
}

// Settings page: retention target, daily new-word cap, review limit. Null leaves a value unchanged.
export const saveSettings = async ({ retention = null, dailyNewMax = null, reviewLimit = null }) =>
  must(await sb.rpc('save_settings', { p_retention: retention, p_daily_new_max: dailyNewMax, p_review_limit: reviewLimit }));

// Every row the member owns, for export (R31). The event log is read in pages because the API caps a
// response at 1000 rows.
export async function exportData() {
  const log = await read('review_log', 'id',
    'id,word_id,kind,grade,hinted,reviewed_at,day,elapsed_days,retrievability,stability_after,difficulty_after,seq');
  return log.sort((a, b) => Date.parse(a.reviewed_at) - Date.parse(b.reviewed_at) || a.seq - b.seq);
}

// Whether this account may read the AI research pages (research.html); only used to show the nav link.
export const researchAccess = async () => must(await sb.rpc('research_access')) === true;

// Calibration (R37): predicted recall probability bins against the share actually recalled.
export const myCalibration = async () => must(await sb.rpc('my_calibration'));
