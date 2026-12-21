"""Read-only comparison. Does not call Hermes or write to its configuration."""
from render import render,config,root,load
from pathlib import Path
import json,sys
base=Path.home()/'.hermes/profiles'
home=base/config['profile']
store=Path.home()/'.local/share/webmaster'
live=json.loads((home/'cron/jobs.json').read_text())['jobs']
errors=[]
def check(name,ok):
    if not ok:errors.append(name)
def same(source,target):check(source,target.is_file() and target.read_bytes()==(root/source).read_bytes())
for j in config['jobs']:
    key=j['key'];matched=[x for x in live if x['name']==j['name']]
    if len(matched)!=1:errors.append(key+' missing/duplicate');continue
    x=matched[0];s=x['schedule']
    check(key+' enabled',x.get('enabled') and x.get('state')=='scheduled')
    check(key+' schedule',s.get('expr',s.get('run_at'))==j['schedule'] and x.get('timezone')==config['timezone'])
    for field in ('model','provider','catch_up','no_agent'):check(key+' '+field,x.get(field)==j[field])
    if 'reasoning_effort' in j:check(key+' reasoning_effort',x.get('reasoning_effort')==j['reasoning_effort'])
    check(key+' delivery',x['deliver']==j['delivery'])
    check(key+' prompt',(x.get('prompt') or '').strip()==('' if j['no_agent'] else render(key,'local').strip()))
    if j['sql']:check(key+' workdir',x.get('workdir')==str(root))
    target=Path(j['script']).name if j['script'] else None
    check(key+' script',x.get('script')==target)
    if target:same(j['script'],home/'scripts'/target)
    print(key,x['id'],x.get('next_run_at'))
if 'nutrition' in config:
    check('nutrition skill',render('nutrition','local')==(base/'nutrition/skills/fit-log-food/SKILL.md').read_text())
    for name in ['food.py','tfda.py','test_food.py','test_tfda.py']:same('automation/fitfood/'+name,store/'food'/name)
    for name in ['garmin.py','garmin_local.py']:same('automation/garmin/'+name,store/'garmin-runtime'/name)
if errors:sys.exit('DIFF: '+', '.join(errors))
print('MATCH',root.name)
