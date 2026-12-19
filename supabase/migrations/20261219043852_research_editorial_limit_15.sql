-- Keep the existing save path, signatures, grants and release exemption intact.
do $migration$
declare
  body text := pg_get_functiondef('ai_research.save_report(uuid,date,date,date,text,jsonb)'::regprocedure);
  old_limit text := $rule$HAVING count(DISTINCT (x->>'rank')::int)>10$rule$;
begin
  if strpos(body,old_limit)=0 or strpos(body,$rule$x->>'category'<>'release'$rule$)=0 then
    raise exception 'unexpected save_report definition';
  end if;
  execute replace(body,old_limit,$rule$HAVING count(DISTINCT (x->>'rank')::int)>15$rule$);
end $migration$;

-- No fixture survives this block. Both editorial limits are independent.
do $test$
declare
  d date := date '1980-01-03';
  run_id uuid;
  entries jsonb;
  bad jsonb;
  cat text;
begin
  begin
    insert into ai_research.runs(report_date,agent) values (d,'limit-test') returning id into run_id;
    select jsonb_agg(jsonb_build_object(
      'title','test','zh','測試','url','https://example.org/'||run_id||'/'||n,
      'source','test','published',d,'note','ok','rank',n,
      'category',case when n<=15 then 'research' when n<=30 then 'applied' else 'release' end
    ) order by n) into entries from generate_series(1,46) n;

    foreach cat in array array['research','applied'] loop
      bad := case when cat='research'
        then jsonb_set(entries,'{15,category}','"research"')
        else jsonb_set(entries,'{30,category}','"applied"') end;
      begin
        perform ai_research.save_report(run_id,d,d,d,'test',bad);
        raise exception 'accepted 16 ranks for %',cat;
      exception when raise_exception then
        if sqlerrm <> 'Category limit exceeded' then raise; end if;
      end;
    end loop;
    perform ai_research.save_report(run_id,d,d,d,'test',entries);
    if (select count(*) from ai_research.report_items where report_date=d)<>46 then
      raise exception 'expected 15 research, 15 applied, 16 releases';
    end if;
    raise exception using errcode='Z0001', message='rollback fixture';
  exception when sqlstate 'Z0001' then null;
  end;
end $test$;
