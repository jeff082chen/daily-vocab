-- Synthetic v1 data in the shape of the 2026-12 production data (no real content), for the migration tests.
-- Inserting the user fires the v1 claim_owner trigger, which makes it the owner.
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000a', 'owner@example.com');

insert into public.words (id, word, zh, examples, collocations, source, added, status, interval_days, ease, reps,
                          lapses, due, last_reviewed, last_grade, history, suspended, leech_since)
values
  ('alpha', 'alpha', '甲', '[{"en": "an **alpha** test", "zh": "甲"}]', '["a b", "c d"]',
   '{"title": "t", "url": "https://example.com/a"}', '2026-11-01', 'learning', 7, 2.5, 2, 0, '2026-11-12', '2026-11-05',
   'good', '[{"d": "2026-11-02", "g": "good"}, {"d": "2026-11-05", "g": "good"}]', false, null),
  ('beta', 'beta', '乙', '[]', '[]', null, '2026-11-01', 'learning', 1, 1.7, 0, 4, '2026-11-07', '2026-11-06', 'again',
   '[{"d": "2026-11-02", "g": "good"}, {"d": "2026-11-03", "g": "again"}, {"d": "2026-11-04", "g": "again"},
     {"d": "2026-11-05", "g": "again"}, {"d": "2026-11-06", "g": "again", "hint": true}]', true, '2026-11-06'),
  ('gamma-ray', 'gamma ray', '丙', '[]', '[]', null, '2026-11-01', 'known', 60, 2.5, 3, 0, '2026-12-31', '2026-11-01',
   'known', '[]', false, null),
  ('delta', 'delta', '丁', '[]', '[]', null, '2026-11-01', 'learning', 2, 2.2, 0, 0, '2026-11-06', '2026-11-04', 'hard',
   '[{"d": "2026-11-02", "g": "hard", "hint": true}, {"d": "2026-11-04", "g": "hard"}]', false, null),
  ('epsilon', 'epsilon', '戊', '[]', '[]', null, '2026-11-06', 'learning', 0, 2.5, 0, 0, '2026-11-07', null, null,
   '[]', false, null);

insert into public.days (date, new_words, topic, weak, passage_en, passage_zh, hook)
values ('2026-11-01', '["alpha", "beta", "gamma-ray", "delta"]', 'markets', '["beta"]', 'p', 'p',
        '{"title": "h", "url": "https://example.com/h", "source": "S"}'),
       ('2026-11-06', '["epsilon"]', 'film', '[]', 'p', 'p', null);
