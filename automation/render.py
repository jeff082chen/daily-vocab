"""Render to stdout only. No connections, scheduled updates or writes."""
import argparse,json,re
from pathlib import Path
root=Path(__file__).resolve().parents[1]
config=json.loads((root/'automation/jobs.json').read_text())
def load(name):
    path=(root/name).resolve()
    if root not in path.parents:raise ValueError(name)
    return path.read_text().strip()
def render(job,env):
    if env not in ('local','supabase'):raise ValueError(env)
    if job=='nutrition':
        spec=config[job]
        return '\n\n'.join(load(p) for p in spec['rules']+spec[env])+'\n'
    spec=next(x for x in config['jobs'] if x['key']==job)
    if job=='renew' and env!='local':raise ValueError('local key reminder only')
    parts=[load(p) for p in spec['rules']+spec[env]]
    if env=='local' and job not in ('renew','garmin'):parts.insert(0,load('automation/runner.md'))
    for p in spec['sql']:
        text=load(p)
        if env=='local' and job=='report':
            view=load('supabase/schema.sql').split('create or replace view public.set_log with (security_invoker = true) as\n')[1].split(';')[0]
            src='from (\n'+view+'\nwhere s.user_id=(select user_id from public.settings)\n)'
            text,count=re.subn(r'from (?:public\.)?set_log\b( sl| l\b)?',lambda m:src+(m[1] or ' as sl'),text)
            if count<1 or re.search(r'from (?:public\.)?set_log\b',text,re.I):raise ValueError('review view mapping')
        if job=='research':text=text.replace('<部署指定的 agent>','astra-local-3d' if env=='local' else 'chatgpt-3d')
        parts.append(text)
    return '\n\n'.join(parts)+'\n'
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('job');parser.add_argument('environment',choices=['local','supabase'])
    args=parser.parse_args();print(render(args.job,args.environment),end='')
