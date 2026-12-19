-- Standalone rollback fixture. No auth/users or production rows required.
do $test$
declare
 d date := date '1980-01-02';
 original jsonb; extra jsonb; run uuid; newrun uuid;
begin
 begin
  insert into ai_research.runs(report_date,agent) values(d,'test') returning id into run;
  original := jsonb_build_array(jsonb_build_object('title','original','zh','測試','category','research','rank',1,'published',d,'url','https://example.org/'||run,'source','test','note','keep'));
  select jsonb_agg(jsonb_build_object('title','Release','zh','發布','category','release','rank',n,'published',d,'url','https://example.org/'||run||'/'||n,'source','test','note','ok') order by n)
    into extra from generate_series(2,25) n;
  perform ai_research.save_report(run,d,d,d,'keep',original);
  begin
   perform ai_research.save_report(run,d,d,d,'keep new',original||extra);
   raise exception 'ordinary overwrite succeeded';
  exception when raise_exception then
   if sqlerrm not like 'Report already exists%' then raise; end if;
  end;
  insert into ai_research.runs(report_date,agent) values(d,'chatgpt-3d-upgrade') returning id into newrun;
  begin
   perform ai_research.save_report(newrun,d,d,d,'lost',extra);
   raise exception 'missing original accepted';
  exception when raise_exception then
   if sqlerrm not like 'Upgrade must retain%' then raise; end if;
  end;
  begin
   perform ai_research.save_report(newrun,d,d,d,'keep new',original||jsonb_set(extra,'{23,category}','"applied"'));
   raise exception 'order not enforced';
  exception when raise_exception then
   if sqlerrm <> 'Releases must be last' then raise; end if;
  end;
  perform ai_research.save_report(newrun,d,d,d,'keep new',original||extra);
  if (select count(*) from ai_research.report_items where report_date=d)<>25
    or ai_research.save_report(newrun,d,d,d,'keep new',original||extra)->>'status'<>'already_saved'
    then raise exception 'release count or idempotence failed'; end if;
  raise exception using errcode='Z0001', message='rollback test data';
 exception when sqlstate 'Z0001' then null;
 end;
end $test$;
