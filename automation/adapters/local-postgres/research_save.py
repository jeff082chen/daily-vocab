"""Local research scheduler helper: the only way the research job reads and writes ai_research.

The job runs with the repository as its working directory and calls, in this order:

  python3 automation/adapters/local-postgres/research_save.py start   --date D --agent AGENT
  python3 automation/adapters/local-postgres/research_save.py history --since DATE [--find TEXT ...]
  python3 automation/adapters/local-postgres/research_save.py check  ISSUE.json --date D
  python3 automation/adapters/local-postgres/research_save.py save   ISSUE.json --run RUN_ID --date D --start S --end E
  python3 automation/adapters/local-postgres/research_save.py notice --date D
  python3 automation/adapters/local-postgres/research_save.py fail   --run RUN_ID --date D --error TEXT
  python3 automation/adapters/local-postgres/research_save.py render ISSUE.json --start S --end E

`start` reports an existing issue, or that fewer than three days have passed, or opens a run; `history` lists
previously covered sources for deduplication; `check` lists every content problem (ai_research.issue_problems)
and length warnings without writing; `save` calls ai_research.save_issue, reads the issue back and prints the short
Inbox notice; `notice` prints the notice for an issue that is already saved; `fail` closes a run whose issue
could not be saved after the retries, and `render` prints the Markdown of a valid issue without saving it, so the
content can still be delivered. All SQL goes through one psql
command as the research_editor role; JSON is passed inside a dollar quote whose tag never occurs in the data.
The site link comes from $DAILY_VOCAB_SITE or ~/.local/share/webmaster/research-site.txt (private, not in Git).
"""
import argparse
import datetime as dt
import json
import os
import secrets
import shlex
import subprocess
import sys
from pathlib import Path

PSQL = ['/usr/local/bin/docker', 'exec', '-i', 'webmaster-vocabdb-1',
        'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'research_editor', '-d', 'postgres']
DEFAULT_SITE = 'http://127.0.0.1:8081/daily-vocab/'
CATEGORY = {'research': '研究', 'applied': '應用', 'release': '發布'}
# Below these lengths (summary, body and limits together) an entry is probably thinner than the rules ask for.
MIN_CHARS = {'research': 140, 'applied': 120}


def psql_command():
    override = os.environ.get('RESEARCH_PSQL')  # tests: a psql command line for another database
    return shlex.split(override) if override else PSQL


def run_sql(sql):
    done = subprocess.run(psql_command(), input=sql, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit('資料庫錯誤：' + (done.stderr.strip() or done.stdout.strip() or 'psql exited %d' % done.returncode))
    return done.stdout.strip()


def literal(text):
    """A dollar-quoted SQL literal whose tag does not occur in the text."""
    while True:
        tag = '$j' + secrets.token_hex(6) + '$'
        if tag not in text:
            return tag + text + tag


def date_arg(value):
    return dt.date.fromisoformat(value).isoformat()


def uuid_arg(value):
    import uuid
    return str(uuid.UUID(value))


def load_issue(path):
    try:
        content = json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError) as e:
        raise SystemExit('無法讀取 %s：%s' % (path, e))
    return content


def warnings(content):
    """Soft checks the database does not enforce: they are reported, never block saving."""
    out = []
    for n, e in enumerate(content.get('entries') or [], 1):
        if not isinstance(e, dict):
            continue
        need = MIN_CHARS.get(e.get('category'))
        size = sum(len(str(e.get(k) or '').strip()) for k in ('summary', 'body', 'limits'))
        if need and size < need:
            out.append('#%d 內容只有 %d 字，少於 %d 字' % (n, size, need))
    return out


def site():
    value = os.environ.get('DAILY_VOCAB_SITE')
    if not value:
        f = Path.home() / '.local/share/webmaster/research-site.txt'
        value = f.read_text().strip() if f.is_file() else DEFAULT_SITE
    return value if value.endswith('/') else value + '/'


def summary_of(date):
    row = run_sql("""SELECT json_build_object('window_start',r.window_start,'window_end',r.window_end,
 'structured',r.content IS NOT NULL,'payload',jsonb_array_length(r.payload),
 'linked',(SELECT count(*) FROM ai_research.report_items ri WHERE ri.report_date=r.report_date),
 'entries',(SELECT json_object_agg(category,n) FROM (SELECT category,count(DISTINCT rank) n FROM ai_research.report_items
   WHERE report_date=r.report_date GROUP BY category) c))
 FROM ai_research.reports r WHERE r.report_date=DATE '%s';""" % date)
    return json.loads(row) if row else None


def notice(date, info, extra=()):
    counts = info['entries'] or {}
    parts = ['%s %d 項' % (CATEGORY[c], counts.get(c, 0)) for c in CATEGORY]
    lines = ['AI 研究摘要 %s 已存檔（範圍 %s 至 %s）' % (date, info['window_start'], info['window_end']),
             '%s，共 %d 個來源。' % ('、'.join(parts), info['payload'])]
    if info['payload'] != info['linked']:
        lines.append('注意：payload %d 筆與 report_items %d 筆不一致。' % (info['payload'], info['linked']))
    lines += list(extra)
    lines.append('閱讀全文：%sresearch.html?date=%s' % (site(), date))
    return '\n'.join(lines)


def cmd_start(a):
    info = summary_of(a.date)
    if info:
        print(json.dumps({'status': 'exists', 'date': a.date}, ensure_ascii=False))
        print(notice(a.date, info, ['（本日已有存檔，未重新搜尋或寫入）']))
        return
    last = run_sql("SELECT max(window_end) FROM ai_research.reports;")
    if last and dt.date.fromisoformat(a.date) < dt.date.fromisoformat(last) + dt.timedelta(days=3):
        print(json.dumps({'status': 'too_soon', 'date': a.date, 'last_window_end': last}, ensure_ascii=False))
        return
    state = json.loads(run_sql("""SELECT json_build_object('today',(now() AT TIME ZONE 'Asia/Taipei')::date,
 'last_window_end',(SELECT max(window_end) FROM ai_research.reports),
 'open_runs',(SELECT coalesce(json_agg(json_build_object('id',id,'agent',agent,'started_at',started_at)),'[]')
   FROM ai_research.runs WHERE report_date=DATE '%s' AND status='started'));""" % a.date))
    run_id = run_sql("INSERT INTO ai_research.runs(report_date,agent) VALUES (DATE '%s',%s) RETURNING id;" % (a.date, literal(a.agent)))
    state.update(status='started', run_id=run_id)
    print(json.dumps(state, ensure_ascii=False))


def cmd_history(a):
    """Sources covered since a date, or any whose title, URL or identifiers contain one of the search texts."""
    terms = [t.lower() for t in a.find or []]
    where = ["coalesce(ri.report_date, i.first_covered) >= DATE '%s'" % a.since]
    if terms:
        where = ['(' + ' OR '.join("strpos(lower(concat_ws(' ', i.title, i.zh, i.url, i.canonical_url, i.arxiv_id, i.doi)), %s) > 0"
                                   % literal(t) for t in terms) + ')']
    rows = run_sql("""SELECT coalesce(json_agg(x ORDER BY x.covered DESC, x.rank), '[]') FROM (
 SELECT coalesce(ri.report_date, i.first_covered) covered, ri.rank, ri.category, i.title, i.zh, i.canonical_url, i.arxiv_id, i.doi, i.published
 FROM ai_research.items i LEFT JOIN ai_research.report_items ri ON ri.item_id = i.id WHERE %s LIMIT 500) x;""" % where[0])
    print(rows)


def cmd_check(a):
    content = load_issue(a.issue)
    problems = json.loads(run_sql("SELECT to_json(ai_research.issue_problems(DATE '%s', %s::jsonb));"
                                  % (a.date, literal(json.dumps(content, ensure_ascii=False)))))
    print(json.dumps({'problems': problems, 'warnings': warnings(content)}, ensure_ascii=False, indent=1))
    if problems:
        sys.exit(1)


def cmd_save(a):
    content = load_issue(a.issue)
    body = literal(json.dumps(content, ensure_ascii=False))
    result = json.loads(run_sql("SELECT ai_research.save_issue(%s::uuid, DATE '%s', DATE '%s', DATE '%s', %s::jsonb);"
                                % (literal(a.run), a.date, a.start, a.end, body)))
    # Independent read-back: the stored content is what was sent, and every source is linked.
    same = run_sql("SELECT content = %s::jsonb FROM ai_research.reports WHERE report_date = DATE '%s';" % (body, a.date))
    status = run_sql("SELECT status FROM ai_research.runs WHERE id = %s::uuid;" % literal(a.run))
    info = summary_of(a.date)
    if same != 't' or status != 'saved' or not info or info['payload'] != info['linked']:
        raise SystemExit('回讀不符：content=%s run=%s %s' % (same, status, json.dumps(info, ensure_ascii=False)))
    extra = ['提醒：' + w for w in warnings(content)]
    if result.get('status') == 'already_saved':
        extra.insert(0, '（相同內容先前已存檔，這次沒有重複寫入）')
    print(notice(a.date, info, extra))


def cmd_notice(a):
    info = summary_of(a.date)
    if not info:
        raise SystemExit('%s 沒有存檔' % a.date)
    print(notice(a.date, info))


def cmd_render(a):
    content = literal(json.dumps(load_issue(a.issue), ensure_ascii=False))
    print(run_sql("SELECT ai_research.render_issue(DATE '%s', DATE '%s', %s::jsonb);" % (a.start, a.end, content)))


def cmd_fail(a):
    done = run_sql("""UPDATE ai_research.runs SET status='failed', finished_at=now(), error=%s
 WHERE id=%s::uuid AND status='started' AND report_date=DATE '%s'
 AND NOT EXISTS (SELECT 1 FROM ai_research.reports WHERE report_date=DATE '%s') RETURNING id;"""
                   % (literal(a.error[:500]), literal(a.run), a.date, a.date))
    print('run 已標為 failed' if done else 'run 未變更（已存檔、不是 started，或日期不符）')


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest='cmd', required=True)
    s = sub.add_parser('start'); s.add_argument('--date', type=date_arg, required=True); s.add_argument('--agent', required=True)
    s = sub.add_parser('history'); s.add_argument('--since', type=date_arg, default=(dt.date.today() - dt.timedelta(days=21)).isoformat())
    s.add_argument('--find', nargs='+')
    s = sub.add_parser('check'); s.add_argument('issue'); s.add_argument('--date', type=date_arg, required=True)
    s = sub.add_parser('save'); s.add_argument('issue'); s.add_argument('--run', type=uuid_arg, required=True)
    for k in ('date', 'start', 'end'):
        s.add_argument('--' + k, type=date_arg, required=True)
    s = sub.add_parser('notice'); s.add_argument('--date', type=date_arg, required=True)
    s = sub.add_parser('fail'); s.add_argument('--run', type=uuid_arg, required=True)
    s.add_argument('--date', type=date_arg, required=True); s.add_argument('--error', required=True)
    s = sub.add_parser('render'); s.add_argument('issue')
    s.add_argument('--start', type=date_arg, required=True); s.add_argument('--end', type=date_arg, required=True)
    a = p.parse_args(argv)
    {'start': cmd_start, 'history': cmd_history, 'check': cmd_check, 'save': cmd_save, 'notice': cmd_notice, 'fail': cmd_fail, 'render': cmd_render}[a.cmd](a)


if __name__ == '__main__':
    main()
