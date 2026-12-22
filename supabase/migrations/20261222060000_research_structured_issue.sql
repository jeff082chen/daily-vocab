-- Structured research issues: one canonical JSON document per issue, from which the database itself renders
-- the Markdown the website shows. Scheduled models fill in content only; they no longer choose the layout,
-- write a free-form Markdown copy or a separate per-source note, so issues read the same whichever model ran.
--
-- Content shape (version 1). Entry numbers are the positions in `entries`, counted from 1:
-- {
--   "intro": "optional scope note",
--   "entries": [{
--     "category": "research" | "applied" | "release",
--     "headline": "...", "summary": "...",            -- summary: the conclusion (research) or the gist
--     "body": "optional Markdown: paragraphs and '- ' bullets",
--     "limits": "...",                                -- required for research and applied
--     "tier": 1 | 2 | 3, "coverage": ["A1", ...],     -- applied only
--     "vendor": "...", "status": "...",               -- release only
--     "topics": ["..."], "update_reason": null | "...",
--     "sources": [{"title","url","source","published", "canonical_url"?, "arxiv_id"?, "doi"?}]
--   }],
--   "coverage_notes": {"A3": "why nothing qualified", ...}, -- required for every direction no entry covers
--   "vendors": [{"vendor": "...", "result": "..."}],
--   "limitations": ["..."]
-- }
-- Issues saved before this migration keep their Markdown and have no content.

ALTER TABLE ai_research.reports
  ADD COLUMN content jsonb CHECK (content IS NULL OR jsonb_typeof(content) = 'object');

CREATE FUNCTION ai_research.coverage_directions() RETURNS TABLE(code text, label text, ord integer)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  VALUES ('A1','agent 架構與 harness',1), ('A2','agent 能力與工程機制',2), ('A3','開源 agent 框架',3),
         ('A4','推論與部署工具',4), ('A5','MCP 工程',5), ('A6','專業領域 skill 與工作流程',6),
         ('A7','AI 使用方法論與人機協作',7), ('B1','安全、隱私與合規工具',8), ('B2','AI 法律爭端',9),
         ('C1','模型比較',10), ('C2','評測工具與 leaderboard',11)
$$;

-- Every problem with a content document, so a scheduler can fix them all in one retry. Empty when valid.
CREATE FUNCTION ai_research.issue_problems(p_date date, p_content jsonb) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE
  p text[] := '{}'; e jsonb; s jsonb; k text; n integer := 0; m integer; cat text; prev_cat integer := 0; c integer;
  prev_tier integer := 0; tier integer; covered text[] := '{}'; codes text[];
  counts jsonb := '{"research":0,"applied":0,"release":0}';
  blank CONSTANT text := '^[[:space:]]*$';
BEGIN
  IF p_content IS NULL OR jsonb_typeof(p_content) <> 'object' THEN RETURN array['content must be a JSON object']; END IF;
  SELECT array_agg(x.code ORDER BY x.ord) INTO codes FROM ai_research.coverage_directions() x;
  FOR k IN SELECT jsonb_object_keys(p_content) LOOP
    IF k NOT IN ('intro','entries','coverage_notes','vendors','limitations') THEN p := p || format('unknown top-level key "%s"', k); END IF;
  END LOOP;
  IF p_content ? 'intro' AND jsonb_typeof(p_content->'intro') NOT IN ('string','null') THEN p := p || 'intro must be a string'::text; END IF;
  IF jsonb_typeof(p_content->'entries') IS DISTINCT FROM 'array' OR jsonb_array_length(p_content->'entries') = 0 THEN
    RETURN p || 'entries must be a non-empty array'::text;
  END IF;

  FOR e IN SELECT value FROM jsonb_array_elements(p_content->'entries') LOOP
    n := n + 1;
    IF jsonb_typeof(e) <> 'object' THEN p := p || format('entry %s: must be an object', n); CONTINUE; END IF;
    FOR k IN SELECT jsonb_object_keys(e) LOOP
      IF k NOT IN ('category','headline','summary','body','limits','tier','coverage','vendor','status','topics','update_reason','sources') THEN
        p := p || format('entry %s: unknown key "%s"', n, k);
      END IF;
    END LOOP;
    cat := e->>'category';
    c := CASE cat WHEN 'research' THEN 1 WHEN 'applied' THEN 2 WHEN 'release' THEN 3 END;
    IF c IS NULL THEN p := p || format('entry %s: category must be research, applied or release', n); CONTINUE; END IF;
    IF c < prev_cat THEN p := p || format('entry %s: entries must be ordered research, then applied, then release', n); END IF;
    prev_cat := greatest(prev_cat, c);
    counts := jsonb_set(counts, array[cat], to_jsonb((counts->>cat)::int + 1));
    FOREACH k IN ARRAY array['headline','summary'] LOOP
      IF jsonb_typeof(e->k) IS DISTINCT FROM 'string' OR e->>k ~ blank THEN p := p || format('entry %s: %s is required', n, k); END IF;
    END LOOP;
    IF e->>'headline' ~ '[\n\r]' THEN p := p || format('entry %s: headline must be one line', n); END IF;
    FOREACH k IN ARRAY array['body','limits','update_reason','vendor','status'] LOOP
      IF e ? k AND jsonb_typeof(e->k) NOT IN ('string','null') THEN p := p || format('entry %s: %s must be a string', n, k); END IF;
    END LOOP;
    IF cat IN ('research','applied') AND coalesce(e->>'limits','') ~ blank THEN p := p || format('entry %s: limits is required for %s', n, cat); END IF;
    IF cat = 'applied' THEN
      tier := CASE WHEN jsonb_typeof(e->'tier') = 'number' AND e->>'tier' IN ('1','2','3') THEN (e->>'tier')::int END;
      IF tier IS NULL THEN p := p || format('entry %s: tier must be 1, 2 or 3', n);
      ELSIF tier < prev_tier THEN p := p || format('entry %s: applied entries must be ordered by tier', n);
      ELSE prev_tier := tier; END IF;
      IF jsonb_typeof(e->'coverage') IS DISTINCT FROM 'array' OR jsonb_array_length(e->'coverage') = 0 THEN
        p := p || format('entry %s: coverage must list at least one direction (A1–C2)', n);
      ELSE
        FOR s IN SELECT value FROM jsonb_array_elements(e->'coverage') LOOP
          IF jsonb_typeof(s) <> 'string' OR NOT (s #>> '{}') = ANY(codes) THEN p := p || format('entry %s: unknown coverage direction %s', n, s);
          ELSE covered := covered || (s #>> '{}'); END IF;
        END LOOP;
      END IF;
    ELSIF e ? 'tier' OR e ? 'coverage' THEN p := p || format('entry %s: tier and coverage are for applied entries only', n);
    END IF;
    IF cat = 'release' THEN
      IF coalesce(e->>'vendor','') ~ blank THEN p := p || format('entry %s: vendor is required for release', n); END IF;
      IF coalesce(e->>'status','') ~ blank THEN p := p || format('entry %s: status is required for release', n); END IF;
    ELSIF e ? 'vendor' OR e ? 'status' THEN p := p || format('entry %s: vendor and status are for release entries only', n);
    END IF;
    IF e ? 'topics' AND (jsonb_typeof(e->'topics') <> 'array'
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(e->'topics') t WHERE jsonb_typeof(t) <> 'string')) THEN
      p := p || format('entry %s: topics must be an array of strings', n);
    END IF;
    IF jsonb_typeof(e->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(e->'sources') = 0 THEN
      p := p || format('entry %s: sources must be a non-empty array', n); CONTINUE;
    END IF;
    m := 0;
    FOR s IN SELECT value FROM jsonb_array_elements(e->'sources') LOOP
      m := m + 1;
      IF jsonb_typeof(s) <> 'object' THEN p := p || format('entry %s source %s: must be an object', n, m); CONTINUE; END IF;
      FOR k IN SELECT jsonb_object_keys(s) LOOP
        IF k NOT IN ('title','url','canonical_url','arxiv_id','doi','source','published') THEN p := p || format('entry %s source %s: unknown key "%s"', n, m, k); END IF;
      END LOOP;
      FOREACH k IN ARRAY array['title','source'] LOOP
        IF jsonb_typeof(s->k) IS DISTINCT FROM 'string' OR s->>k ~ blank THEN p := p || format('entry %s source %s: %s is required', n, m, k); END IF;
      END LOOP;
      IF coalesce(s->>'url','') !~ '^https://[^[:space:]]+$' THEN p := p || format('entry %s source %s: url must be an https URL', n, m); END IF;
      IF s ? 'canonical_url' AND s->'canonical_url' <> 'null' AND coalesce(s->>'canonical_url','') !~ '^https://[^[:space:]]+$' THEN
        p := p || format('entry %s source %s: canonical_url must be an https URL', n, m);
      END IF;
      IF coalesce(s->>'published','') !~ '^\d{4}-\d{2}-\d{2}$' OR pg_input_is_valid(s->>'published','date') IS NOT TRUE THEN
        p := p || format('entry %s source %s: published must be YYYY-MM-DD', n, m);
      ELSIF (s->>'published')::date > p_date THEN p := p || format('entry %s source %s: published is after the report date', n, m);
      END IF;
    END LOOP;
  END LOOP;

  IF (counts->>'research')::int > 15 THEN p := p || 'at most 15 research entries'::text; END IF;
  IF (counts->>'applied')::int > 15 THEN p := p || 'at most 15 applied entries'::text; END IF;

  IF p_content ? 'coverage_notes' AND jsonb_typeof(p_content->'coverage_notes') <> 'object' THEN
    p := p || 'coverage_notes must be an object keyed by direction'::text;
  ELSE
    FOR k IN SELECT jsonb_object_keys(coalesce(p_content->'coverage_notes','{}')) LOOP
      IF NOT k = ANY(codes) THEN p := p || format('coverage_notes: unknown direction "%s"', k); END IF;
    END LOOP;
    FOREACH k IN ARRAY codes LOOP
      IF NOT k = ANY(covered) AND coalesce(p_content->'coverage_notes'->>k,'') ~ blank THEN
        p := p || format('coverage_notes.%s is required: no applied entry covers it, so say what was searched and why nothing qualified', k);
      END IF;
    END LOOP;
  END IF;
  IF jsonb_typeof(p_content->'vendors') IS DISTINCT FROM 'array' OR jsonb_array_length(p_content->'vendors') = 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_content->'vendors') v
                WHERE jsonb_typeof(v) <> 'object' OR coalesce(v->>'vendor','') ~ blank OR coalesce(v->>'result','') ~ blank
                   OR EXISTS (SELECT 1 FROM jsonb_object_keys(v) key WHERE key NOT IN ('vendor','result'))) THEN
    p := p || 'vendors must be a non-empty array of {vendor, result}'::text;
  END IF;
  IF p_content ? 'limitations' AND (jsonb_typeof(p_content->'limitations') <> 'array'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_content->'limitations') l WHERE jsonb_typeof(l) <> 'string')) THEN
    p := p || 'limitations must be an array of strings'::text;
  END IF;
  RETURN p;
END $$;

-- The one layout every issue is shown in. Valid content only (see issue_problems).
CREATE FUNCTION ai_research.render_issue(p_start date, p_end date, p_content jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  out text[] := '{}'; e jsonb; n integer := 0; cat text; last_cat text := ''; last_tier integer := 0;
  line text;
  cell CONSTANT text := '[|\n\r]';
BEGIN
  -- The website shows the window above the article, so the Markdown starts with the optional scope note.
  IF coalesce(btrim(p_content->>'intro'),'') <> '' THEN out := out || btrim(p_content->>'intro'); END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(p_content->'entries') LOOP
    n := n + 1;
    cat := e->>'category';
    IF cat <> last_cat THEN
      IF last_cat = 'applied' THEN out := out || ai_research.render_coverage(p_content); END IF;
      out := out || CASE cat WHEN 'research' THEN '## 研究動態' WHEN 'applied' THEN '## 應用層面的新評測與新方向' ELSE '## 前沿產品與模型發布' END;
      last_cat := cat;
    END IF;
    IF cat = 'applied' AND (e->>'tier')::int <> last_tier THEN
      last_tier := (e->>'tier')::int;
      out := out || ('### ' || CASE last_tier WHEN 1 THEN '第一優先' WHEN 2 THEN '第二優先' ELSE '第三優先' END);
    END IF;
    out := out || format('### %s. %s%s', n, CASE WHEN cat = 'release' THEN btrim(e->>'vendor') || '：' ELSE '' END, btrim(e->>'headline'));
    SELECT string_agg(src, '、' ORDER BY o) INTO line FROM (
      SELECT btrim(x->>'source') src, min(o) o FROM jsonb_array_elements(e->'sources') WITH ORDINALITY q(x,o) GROUP BY 1) y;
    SELECT line || '｜發布日期：' || string_agg(pub, '、' ORDER BY pub) INTO line FROM (
      SELECT DISTINCT x->>'published' pub FROM jsonb_array_elements(e->'sources') x) y;
    -- One source: a single line. Several: the line, then one bullet per source so the links stay readable.
    IF jsonb_array_length(e->'sources') = 1 THEN
      SELECT '來源：' || line || '｜原文：' || format('[%s](%s)', regexp_replace(btrim(x->>'title'), '[][\n\r]', ' ', 'g'), btrim(x->>'url'))
        INTO line FROM jsonb_array_elements(e->'sources') x;
    ELSE
      SELECT '來源：' || line || E'\n\n' || string_agg(format('- [%s](%s)（%s）', regexp_replace(btrim(x->>'title'), '[][\n\r]', ' ', 'g'),
          btrim(x->>'url'), btrim(x->>'source')), E'\n' ORDER BY o)
        INTO line FROM jsonb_array_elements(e->'sources') WITH ORDINALITY q(x,o);
    END IF;
    out := out || line;
    IF cat = 'release' THEN out := out || ('**狀態：** ' || btrim(e->>'status')); END IF;
    IF coalesce(btrim(e->>'update_reason'),'') <> '' THEN out := out || ('**新進展：** ' || btrim(e->>'update_reason')); END IF;
    out := out || (CASE WHEN cat = 'research' THEN '**結論：** ' ELSE '' END || btrim(e->>'summary'));
    IF coalesce(btrim(e->>'body'),'') <> '' THEN out := out || btrim(e->>'body'); END IF;
    IF coalesce(btrim(e->>'limits'),'') <> '' THEN out := out || ('**限制：** ' || btrim(e->>'limits')); END IF;
    IF cat = 'applied' THEN
      SELECT '**對應方向：** ' || string_agg(x.code || ' ' || x.label, '、' ORDER BY x.ord) INTO line
        FROM ai_research.coverage_directions() x WHERE e->'coverage' ? x.code;
      out := out || line;
    END IF;
  END LOOP;
  IF last_cat = 'applied' THEN out := out || ai_research.render_coverage(p_content); END IF;
  IF last_cat <> 'release' THEN out := out || '## 前沿產品與模型發布'::text || '本期沒有收錄項目。'::text; END IF;
  SELECT E'### 各廠商查核結果\n\n| 廠商 | 查核結果 |\n|---|---|\n' || string_agg(format('| %s | %s |',
      regexp_replace(btrim(v->>'vendor'), cell, ' ', 'g'), regexp_replace(btrim(v->>'result'), cell, ' ', 'g')), E'\n' ORDER BY i)
    INTO line FROM jsonb_array_elements(p_content->'vendors') WITH ORDINALITY q(v,i);
  out := out || line;
  IF jsonb_array_length(coalesce(p_content->'limitations','[]')) > 0 THEN
    out := out || '## 來源與工具限制'::text;
    SELECT string_agg('- ' || regexp_replace(btrim(l), '[\n\r]+', ' ', 'g'), E'\n') INTO line FROM jsonb_array_elements_text(p_content->'limitations') l;
    out := out || line;
  END IF;
  RETURN array_to_string(out, E'\n\n') || E'\n';
END $$;

-- The coverage check table: directions covered by applied entries come from the entries themselves.
CREATE FUNCTION ai_research.render_coverage(p_content jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT E'### 主題覆蓋檢核\n\n| 方向 | 收錄 | 說明 |\n|---|---|---|\n' || string_agg(format('| %s %s | %s | %s |', x.code, x.label,
      coalesce((SELECT string_agg('#' || i, '、' ORDER BY i) FROM jsonb_array_elements(p_content->'entries') WITH ORDINALITY q(e,i)
                WHERE e->>'category' = 'applied' AND e->'coverage' ? x.code), '未收錄'),
      regexp_replace(coalesce(btrim(p_content->'coverage_notes'->>x.code),''), '[|\n\r]', ' ', 'g')), E'\n' ORDER BY x.ord)
  FROM ai_research.coverage_directions() x
$$;

-- The scheduler's write path for structured issues. Validates the content (all problems in one error),
-- renders the Markdown, flattens it into the per-source payload and saves through save_report, which keeps
-- deduplication, ranking rules and idempotence in one place. A retry with identical content is accepted.
CREATE FUNCTION ai_research.save_issue(p_run_id uuid, p_date date, p_start date, p_end date, p_content jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE problems text[]; v_existing ai_research.reports%ROWTYPE; v_md text; v_items jsonb; v_result jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_research.save_report',0));
  SELECT * INTO v_existing FROM ai_research.reports WHERE report_date = p_date;
  IF FOUND THEN
    IF v_existing.content IS NOT DISTINCT FROM p_content AND v_existing.window_start = p_start AND v_existing.window_end = p_end
       AND EXISTS (SELECT 1 FROM ai_research.runs WHERE id = p_run_id AND report_date = p_date AND status IN ('started','saved')) THEN
      UPDATE ai_research.runs SET status = 'saved', finished_at = now(), error = NULL WHERE id = p_run_id;
      RETURN jsonb_build_object('status','already_saved','report_date',p_date,'entries',jsonb_array_length(p_content->'entries'),'sources',jsonb_array_length(v_existing.payload));
    END IF;
    RAISE EXCEPTION 'Report already exists with different content; reuse stored report';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR p_end > p_date THEN RAISE EXCEPTION 'Invalid window: % to % for %', p_start, p_end, p_date; END IF;
  problems := ai_research.issue_problems(p_date, p_content);
  IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'Invalid content (% problems): %', cardinality(problems), array_to_string(problems, '; '); END IF;
  v_md := ai_research.render_issue(p_start, p_end, p_content);
  SELECT jsonb_agg(jsonb_build_object(
      'title', btrim(s->>'title'), 'zh', btrim(e->>'headline'), 'url', btrim(s->>'url'),
      'canonical_url', nullif(btrim(s->>'canonical_url'),''), 'arxiv_id', nullif(btrim(s->>'arxiv_id'),''), 'doi', nullif(btrim(s->>'doi'),''),
      'source', btrim(s->>'source'), 'published', s->>'published', 'category', e->>'category', 'rank', i,
      'topics', coalesce(e->'topics','[]'), 'note', btrim(e->>'summary'), 'update_reason', nullif(btrim(e->>'update_reason'),''))
    ORDER BY i, j)
    INTO v_items
    FROM jsonb_array_elements(p_content->'entries') WITH ORDINALITY q(e,i), jsonb_array_elements(e->'sources') WITH ORDINALITY r(s,j);
  v_result := ai_research.save_report(p_run_id, p_date, p_start, p_end, v_md, v_items);
  UPDATE ai_research.reports SET content = p_content WHERE report_date = p_date;
  RETURN v_result || jsonb_build_object('entries', jsonb_array_length(p_content->'entries'), 'sources', jsonb_array_length(v_items));
END $$;

REVOKE ALL ON FUNCTION ai_research.coverage_directions(), ai_research.issue_problems(date,jsonb), ai_research.render_issue(date,date,jsonb),
  ai_research.render_coverage(jsonb), ai_research.save_issue(uuid,date,date,date,jsonb) FROM PUBLIC, anon, authenticated, service_role;
DO $$ BEGIN
  -- The local scheduler role (automation/adapters/local-postgres/vocab_jobs.sql), where it exists.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'research_editor') THEN
    GRANT EXECUTE ON FUNCTION ai_research.coverage_directions(), ai_research.issue_problems(date,jsonb), ai_research.render_issue(date,date,jsonb),
      ai_research.render_coverage(jsonb), ai_research.save_issue(uuid,date,date,date,jsonb) TO research_editor;
  END IF;
END $$;

-- The history page: one card per numbered entry, with all of its sources, instead of one card per source.
CREATE OR REPLACE FUNCTION public.research_archive(p_offset integer DEFAULT 0,p_query text DEFAULT '',p_category text DEFAULT '') RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.covered DESC,x.rank NULLS LAST,x.id),'[]'::jsonb) FROM (
 SELECT (array_agg(i.id ORDER BY i.published, i.id))[1] AS id,
 (array_agg(i.title ORDER BY i.published, i.id))[1] AS title,
 (array_agg(i.zh ORDER BY i.published, i.id))[1] AS zh,
 (array_agg(i.url ORDER BY i.published, i.id))[1] AS url,
 string_agg(DISTINCT i.source, '、') AS source, min(i.published) AS published,
 (jsonb_agg(to_jsonb(i.topics) ORDER BY i.published, i.id))->0 AS topics,
 (array_agg(coalesce(ri.note,i.note) ORDER BY i.published, i.id))[1] AS note,
 coalesce(ri.report_date,i.first_covered) AS covered,
 ri.report_date, ri.rank, ri.category,
 (array_agg(ri.update_reason ORDER BY i.published, i.id) FILTER (WHERE ri.update_reason IS NOT NULL))[1] AS update_reason,
 jsonb_agg(jsonb_build_object('title',i.title,'url',i.url,'source',i.source,'published',i.published) ORDER BY i.published, i.id) AS sources
 FROM ai_research.items i LEFT JOIN ai_research.report_items ri ON ri.item_id=i.id
 WHERE (coalesce(p_category,'')='' OR ri.category=p_category)
 AND (coalesce(p_query,'')='' OR strpos(lower(concat_ws(' ',i.title,i.zh,i.source,i.note,ri.note,array_to_string(i.topics,' '))),lower(left(p_query,200)))>0)
 GROUP BY coalesce(ri.report_date,i.first_covered), ri.report_date, ri.rank, ri.category, CASE WHEN ri.rank IS NULL THEN i.id END
 ORDER BY covered DESC,ri.rank NULLS LAST,id LIMIT 51 OFFSET greatest(coalesce(p_offset,0),0)) x
$$;

-- The report page lays out structured issues itself (collapsible sections, swipeable entries); older issues
-- have no content and keep their Markdown.
CREATE OR REPLACE FUNCTION public.research_report(p_date date DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('report_date',report_date,'window_start',window_start,'window_end',window_end,'markdown',markdown,'content',content)
 FROM ai_research.reports
 WHERE report_date <= (now() AT TIME ZONE 'Asia/Taipei')::date AND (p_date IS NULL OR report_date=p_date)
 ORDER BY report_date DESC LIMIT 1
$$;
