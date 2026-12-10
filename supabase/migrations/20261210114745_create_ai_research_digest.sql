CREATE SCHEMA ai_research;
REVOKE ALL ON SCHEMA ai_research FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE ai_research.items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 title text NOT NULL CHECK (btrim(title) <> ''),
 zh text NOT NULL CHECK (btrim(zh) <> ''),
 url text NOT NULL CHECK (url ~ '^https://[^[:space:]]+$'),
 canonical_url text NOT NULL UNIQUE CHECK (canonical_url ~ '^https://[^[:space:]]+$'),
 arxiv_id text UNIQUE CHECK (arxiv_id IS NULL OR arxiv_id ~ '^[0-9]{4}\.[0-9]{4,5}$'),
 doi text UNIQUE CHECK (doi IS NULL OR doi = lower(doi)),
 source text NOT NULL CHECK (btrim(source) <> ''),
 published date NOT NULL,
 first_covered date NOT NULL CHECK (first_covered >= published),
 topics text[] NOT NULL DEFAULT '{}',
 note text NOT NULL CHECK (btrim(note) <> ''),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_research.reports (
 report_date date PRIMARY KEY,
 window_start date NOT NULL,
 window_end date NOT NULL,
 markdown text NOT NULL CHECK (btrim(markdown) <> ''),
 payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'array'),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (window_start <= window_end AND window_end <= report_date)
);
CREATE TABLE ai_research.report_items (
 report_date date NOT NULL REFERENCES ai_research.reports(report_date),
 item_id uuid NOT NULL REFERENCES ai_research.items(id),
 rank integer NOT NULL CHECK (rank BETWEEN 1 AND 20),
 category text NOT NULL CHECK (category IN ('research','applied')),
 note text NOT NULL CHECK (btrim(note) <> ''),
 update_reason text,
 PRIMARY KEY (report_date,item_id)
);
CREATE INDEX report_items_item_id_idx ON ai_research.report_items(item_id);
CREATE TABLE ai_research.runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 report_date date NOT NULL,
 agent text NOT NULL CHECK (btrim(agent) <> ''),
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','saved','failed')),
 delivery_status text NOT NULL DEFAULT 'unconfirmed' CHECK (delivery_status IN ('unconfirmed','confirmed','failed')),
 error text
);
CREATE INDEX runs_report_date_idx ON ai_research.runs(report_date);
ALTER TABLE ai_research.items ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_research.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_research.report_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_research.runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA ai_research FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION ai_research.save_report(p_run_id uuid, p_date date, p_start date, p_end date, p_markdown text, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE e jsonb; v_id uuid; v_url text; v_arxiv text; v_doi text; v_count integer; v_rank integer; v_reason text; v_existing ai_research.reports%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('ai_research.save_report',0));
 IF NOT EXISTS (SELECT 1 FROM ai_research.runs WHERE id=p_run_id AND report_date=p_date AND status IN ('started','saved')) THEN RAISE EXCEPTION 'Invalid run'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' THEN RAISE EXCEPTION 'Expected array'; END IF;
 SELECT * INTO v_existing FROM ai_research.reports WHERE report_date=p_date;
 IF FOUND THEN
   IF v_existing.payload IS DISTINCT FROM p_items OR v_existing.markdown IS DISTINCT FROM p_markdown OR v_existing.window_start IS DISTINCT FROM p_start OR v_existing.window_end IS DISTINCT FROM p_end THEN RAISE EXCEPTION 'Report already exists with different content; reuse stored report'; END IF;
   UPDATE ai_research.runs SET status='saved', finished_at=now(), error=NULL WHERE id=p_run_id;
   RETURN jsonb_build_object('status','already_saved','report_date',p_date,'items',jsonb_array_length(p_items));
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) x WHERE x->>'category' IS NULL OR x->>'category' NOT IN ('research','applied') OR x->>'rank' IS NULL OR (x->>'rank')::integer NOT BETWEEN 1 AND 20) THEN RAISE EXCEPTION 'Invalid rank/category'; END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) x GROUP BY (x->>'rank')::int HAVING count(DISTINCT x->>'category')>1) THEN RAISE EXCEPTION 'Rank spans categories'; END IF;
 SELECT count(DISTINCT (x->>'rank')::int) INTO v_count FROM jsonb_array_elements(p_items) x;
 IF EXISTS (SELECT 1 FROM generate_series(1,v_count) r WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) x WHERE (x->>'rank')::int=r)) THEN RAISE EXCEPTION 'Ranks not consecutive'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) x GROUP BY x->>'category' HAVING count(DISTINCT (x->>'rank')::int)>10) THEN RAISE EXCEPTION 'Category limit exceeded'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) a CROSS JOIN jsonb_array_elements(p_items) b WHERE a->>'category'='applied' AND b->>'category'='research' AND (a->>'rank')::int < (b->>'rank')::int) THEN RAISE EXCEPTION 'Research must precede applied'; END IF;
 INSERT INTO ai_research.reports(report_date,window_start,window_end,markdown,payload) VALUES(p_date,p_start,p_end,p_markdown,p_items);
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
     IF v_reason IS NULL THEN RAISE EXCEPTION 'Previously covered: %',v_url; END IF;
   ELSE
     INSERT INTO ai_research.items(title,zh,url,canonical_url,arxiv_id,doi,source,published,first_covered,topics,note)
     VALUES(e->>'title',e->>'zh',e->>'url',v_url,v_arxiv,v_doi,e->>'source',(e->>'published')::date,p_date,ARRAY(SELECT jsonb_array_elements_text(coalesce(e->'topics','[]'::jsonb))),e->>'note') RETURNING id INTO v_id;
   END IF;
   INSERT INTO ai_research.report_items(report_date,item_id,rank,category,note,update_reason) VALUES(p_date,v_id,v_rank,e->>'category',e->>'note',v_reason);
 END LOOP;
 UPDATE ai_research.runs SET status='saved', finished_at=now(), error=NULL WHERE id=p_run_id;
 RETURN jsonb_build_object('status','saved','report_date',p_date,'items',jsonb_array_length(p_items));
END $$;
REVOKE ALL ON FUNCTION ai_research.save_report(uuid,date,date,date,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
