"""Pure helpers of automation/adapters/local-postgres/research_save.py (no database).
The database side, save_issue and its validation, is covered by tests/db/research_issue.test.sql."""
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'automation/adapters/local-postgres'))
import research_save as rs  # noqa: E402


class Helpers(unittest.TestCase):
    def test_start_waits_five_calendar_days(self):
        for date, status in [('2026-12-28', 'too_soon'), ('2026-12-29', 'too_soon'),
                             ('2026-12-30', 'started'), ('2027-01-01', 'started')]:
            with self.subTest(date=date), mock.patch.object(rs, 'summary_of', return_value=None), \
                    mock.patch.object(rs, 'run_sql', side_effect=['2026-12-25', '{}', 'id']) as sql, \
                    mock.patch('builtins.print') as output:
                rs.cmd_start(mock.Mock(date=date, agent='test'))
                self.assertEqual(rs.json.loads(output.call_args.args[0])['status'], status)
                self.assertEqual(sql.call_count, 1 if status == 'too_soon' else 3)

    def test_literal_tag_never_occurs_in_the_text(self):
        with mock.patch.object(rs.secrets, 'token_hex', side_effect=['aaaaaaaaaaaa', 'bbbbbbbbbbbb']):
            text = "x $jaaaaaaaaaaaa$ '; drop table y; --"
            self.assertEqual(rs.literal(text), '$jbbbbbbbbbbbb$' + text + '$jbbbbbbbbbbbb$')

    def test_warnings_count_summary_body_and_limits(self):
        content = {'entries': [
            {'category': 'research', 'summary': '短', 'limits': '少'},
            {'category': 'applied', 'summary': '字' * 80, 'body': '字' * 30, 'limits': '字' * 20},
            {'category': 'release', 'summary': '短'},
            'not an entry']}
        self.assertEqual(rs.warnings(content), ['#1 內容只有 2 字，少於 140 字'])

    def test_notice_lists_counts_link_and_mismatch(self):
        info = {'window_start': '2026-12-19', 'window_end': '2026-12-22', 'payload': 46, 'linked': 45,
                'entries': {'research': 13, 'release': 4}}
        with mock.patch.dict(os.environ, {'DAILY_VOCAB_SITE': 'https://vocab.example/daily-vocab'}):
            text = rs.notice('2026-12-22', info, ['提醒：#3 太短'])
        self.assertEqual(text.splitlines(), [
            'AI 研究摘要 2026-12-22 已存檔（範圍 2026-12-19 至 2026-12-22）',
            '研究 13 項、應用 0 項、發布 4 項，共 46 個來源。',
            '注意：payload 46 筆與 report_items 45 筆不一致。',
            '提醒：#3 太短',
            '閱讀全文：https://vocab.example/daily-vocab/research.html?date=2026-12-22'])

    def test_arguments_are_validated_before_any_sql(self):
        for argv in (['start', '--date', "2026-12-22'; --", '--agent', 'a'],
                     ['save', 'x.json', '--run', 'not-a-uuid', '--date', '2026-12-22', '--start', '2026-12-19', '--end', '2026-12-22']):
            with mock.patch.object(rs, 'run_sql') as sql, mock.patch('sys.stderr'):
                with self.assertRaises(SystemExit):
                    rs.main(argv)
                sql.assert_not_called()


if __name__ == '__main__':
    unittest.main()
