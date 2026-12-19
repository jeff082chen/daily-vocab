-- Research and applied remain capped at ten ranks each. Releases are exhaustive.
alter table ai_research.report_items
  drop constraint report_items_category_check,
  drop constraint report_items_rank_check,
  add constraint report_items_category_check check (category in ('research','applied','release')),
  add constraint report_items_rank_check check (rank > 0);

CREATE OR REPLACE FUNCTION ai_research.save_report(p_run_id uuid, p_date date, p_start date, p_end date, p_markdown text, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE upgrading boolean := false; e jsonb; v_id uuid; v_url text; v_arxiv text; v_doi text; v_count integer; v_rank integer; v_reason text; v_existing ai_research.reports%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('ai_research.save_report',0));
 IF NOT EXISTS (SELECT 1 FROM ai_research.runs WHERE id=p_run_id AND report_date=p_date AND status IN ('started','saved')) THEN RAISE EXCEPTION 'Invalid run'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN RAISE EXCEPTION 'Expected array'; END IF;
 SELECT * INTO v_existing FROM ai_research.reports WHERE report_date=p_date;
 -- Explicit one-time upgrade from a two-section issue. Ordinary retries are immutable.
 IF FOUND THEN
   upgrading := EXISTS (SELECT 1 FROM ai_research.runs WHERE id=p_run_id AND agent='chatgpt-3d-upgrade' AND status='started')
     AND v_existing.window_start=p_start AND v_existing.window_end=p_end
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_existing.payload) o WHERE o->>'category'='release')
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) x WHERE x->>'category'='release');
   IF upgrading THEN
     -- Preserve every previously published source, including its note and category.
     IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_existing.payload) o
       WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) x WHERE (x - 'rank') = (o - 'rank'))
       OR strpos(p_markdown,o->>'note')=0)
       THEN RAISE EXCEPTION 'Upgrade must retain existing entries'; END IF;
   ELSE
     IF v_existing.payload IS DISTINCT FROM p_items OR v_existing.markdown IS DISTINCT FROM p_markdown OR v_existing.window_start IS DISTINCT FROM p_start OR v_existing.window_end IS DISTINCT FROM p_end THEN RAISE EXCEPTION 'Report already exists with different content; reuse stored report'; END IF;
     UPDATE ai_research.runs SET status='saved', finished_at=now(), error=NULL WHERE id=p_run_id;
     RETURN jsonb_build_object('status','already_saved','report_date',p_date,'items',jsonb_array_length(p_items));
   END IF;
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) x WHERE x->>'category' IS NULL OR x->>'category' NOT IN ('research','applied','release') OR x->>'rank' IS NULL OR (x->>'rank')::integer < 1) THEN RAISE EXCEPTION 'Invalid rank/category'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) x GROUP BY (x->>'rank')::int HAVING count(DISTINCT x->>'category')>1) THEN RAISE EXCEPTION 'Rank spans categories'; END IF;
 SELECT count(DISTINCT (x->>'rank')::int) INTO v_count FROM jsonb_array_elements(p_items) x;
 IF EXISTS (SELECT 1 FROM generate_series(1,v_count) r WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) x WHERE (x->>'rank')::int=r)) THEN RAISE EXCEPTION 'Ranks not consecutive'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) x WHERE x->>'category'<>'release' GROUP BY x->>'category' HAVING count(DISTINCT (x->>'rank')::int)>10) THEN RAISE EXCEPTION 'Category limit exceeded'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) a CROSS JOIN jsonb_array_elements(p_items) b WHERE a->>'category'='applied' AND b->>'category'='research' AND (a->>'rank')::int < (b->>'rank')::int) THEN RAISE EXCEPTION 'Research must precede applied'; END IF;
 IF (SELECT max((x->>'rank')::int) FROM jsonb_array_elements(p_items) x WHERE x->>'category'<>'release')
    >= (SELECT min((x->>'rank')::int) FROM jsonb_array_elements(p_items) x WHERE x->>'category'='release')
    THEN RAISE EXCEPTION 'Releases must be last'; END IF;
 IF upgrading THEN
   UPDATE ai_research.reports SET markdown=p_markdown, payload=p_items WHERE report_date=p_date;
 ELSE
 INSERT INTO ai_research.reports(report_date,window_start,window_end,markdown,payload) VALUES(p_date,p_start,p_end,p_markdown,p_items);
 END IF;
 FOR e IN SELECT value FROM jsonb_array_elements(p_items) LOOP
   v_url := regexp_replace(split_part(btrim(coalesce(e->>'canonical_url', e->>'url')),'#',1),'/+$','');
   v_arxiv := coalesce(nullif(regexp_replace(lower(btrim(e->>'arxiv_id')),'v[0-9]+$',''),''),substring(v_url from '^https://(arxiv\.org/(abs|pdf)/|huggingface\.co/papers/)([0-9]{4}\.[0-9]{4,5})'));
   -- Extract the numeric identifier independently of the URL prefix.
   IF v_arxiv IS NOT NULL AND v_arxiv !~ '^[0-9]{4}\.[0-9]{4,5}$' THEN v_arxiv := substring(v_url from '[0-9]{4}\.[0-9]{4,5}'); END IF;
   v_doi := nullif(regexp_replace(lower(btrim(e->>'doi')),'^https?://(dx\.)?doi\.org/',''),'');
   v_reason := nullif(btrim(e->>'update_reason'),'');
   v_rank := (e->>'rank')::int;
   SELECT count(*) INTO v_count FROM ai_research.items WHERE canonical_url=v_url OR arxiv_id=v_arxiv OR doi=v_doi;
   IF v_count>1 THEN RAISE EXCEPTION 'Conflicting identifiers: %',v_url; END IF;
   SELECT id INTO v_id FROM ai_research.items WHERE canonical_url=v_url OR arxiv_id=v_arxiv OR doi=v_doi;
   IF FOUND THEN
     IF upgrading AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_existing.payload) o WHERE (o - 'rank') = (e - 'rank')) THEN
       UPDATE ai_research.report_items SET rank=v_rank WHERE report_date=p_date AND item_id=v_id;
       IF NOT FOUND THEN RAISE EXCEPTION 'Missing original link'; END IF;
       CONTINUE;
     END IF;
     IF v_reason IS NULL THEN RAISE EXCEPTION 'Previously covered: %',v_url; END IF;
   ELSE
     INSERT INTO ai_research.items(title,zh,url,canonical_url,arxiv_id,doi,source,published,first_covered,topics,note)
     VALUES(e->>'title',e->>'zh',e->>'url',v_url,v_arxiv,v_doi,e->>'source',(e->>'published')::date,p_date,ARRAY(SELECT jsonb_array_elements_text(coalesce(e->'topics','[]'::jsonb))),e->>'note') RETURNING id INTO v_id;
   END IF;
   INSERT INTO ai_research.report_items(report_date,item_id,rank,category,note,update_reason) VALUES(p_date,v_id,v_rank,e->>'category',e->>'note',v_reason);
 END LOOP;
 IF (SELECT count(*) FROM ai_research.report_items WHERE report_date=p_date) <> jsonb_array_length(p_items)
   THEN RAISE EXCEPTION 'Item count mismatch'; END IF;
 UPDATE ai_research.runs SET status='saved', finished_at=now(), error=NULL WHERE id=p_run_id;
 RETURN jsonb_build_object('status','saved','report_date',p_date,'items',jsonb_array_length(p_items));
END $function$;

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
