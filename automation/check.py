"""Static checks only: no account or database required."""
from pathlib import Path
import json,re
root=Path(__file__).resolve().parents[1]
manifest=root/'automation/jobs.json'
assert manifest.exists(), 'missing jobs manifest'
m=json.loads(manifest.read_text()); assert m['timezone']=='Asia/Taipei'
assert len(m['jobs'])==3 and len({j['name'] for j in m['jobs']})==3
for j in m['jobs']:
    assert j['schedule'] and j['delivery'] in ('inbox','local')
    for key in ('rules','sql','local','supabase'):
        for file in j[key]:
            p=(root/file).resolve();assert root in p.parents and p.is_file(),file
            s=p.read_text(); assert s.strip() and not re.search(r'/Users/|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}',s),file
            if key=='rules':assert not re.search(r'execute_sql|private[.]|docker exec|INSERT INTO|SELECT .*? FROM |project_id|client_secret',s,re.I),file
    if j.get('script'): assert (root/j['script']).is_file()
print('validated',root.name, len(m['jobs']),'jobs')

from render import render
for j in m['jobs']:
    for env in ['local','supabase']:
        if env=='supabase' and j['key']=='renew':continue
        output=render(j['key'],env)
        if env=='local':assert not re.search('execute_sql|jeifueyvqttiwbvgrjwf|pagfhiqhoxschnzwnbak|Geekist',output),j['key']
        else:assert not re.search('docker exec|fitfood.meals',output)
if 'nutrition' in m:
    assert 'fitfood' in render('nutrition','local') and 'execute_sql' not in render('nutrition','local')
    assert 'execute_sql' in render('nutrition','supabase') and 'fitfood.meals' not in render('nutrition','supabase')
    import meal_prompt
