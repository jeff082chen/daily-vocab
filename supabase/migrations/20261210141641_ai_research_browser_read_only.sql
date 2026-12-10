-- Browser reads only; the research scheduler keeps its existing administrative write interface.
CREATE TABLE ai_research.readers (
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE ai_research.readers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ai_research.readers FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO ai_research.readers(user_id)
 SELECT notify_user FROM private.app_config WHERE notify_user IS NOT NULL ON CONFLICT DO NOTHING;
GRANT USAGE ON SCHEMA ai_research TO authenticated;
GRANT SELECT ON ai_research.readers, ai_research.items, ai_research.reports, ai_research.report_items TO authenticated;
CREATE POLICY research_reader_self ON ai_research.readers FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY research_items_read ON ai_research.items FOR SELECT TO authenticated USING (EXISTS(SELECT 1 FROM ai_research.readers WHERE user_id=(SELECT auth.uid())));
CREATE POLICY research_reports_read ON ai_research.reports FOR SELECT TO authenticated USING (EXISTS(SELECT 1 FROM ai_research.readers WHERE user_id=(SELECT auth.uid())));
CREATE POLICY research_links_read ON ai_research.report_items FOR SELECT TO authenticated USING (EXISTS(SELECT 1 FROM ai_research.readers WHERE user_id=(SELECT auth.uid())));
CREATE FUNCTION public.research_access() RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM ai_research.readers WHERE user_id=(SELECT auth.uid()))
$$;
CREATE FUNCTION public.research_report(p_date date DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('report_date',report_date,'window_start',window_start,'window_end',window_end,'markdown',markdown)
 FROM ai_research.reports
 WHERE report_date <= (now() AT TIME ZONE 'Asia/Taipei')::date AND (p_date IS NULL OR report_date=p_date)
 ORDER BY report_date DESC LIMIT 1
$$;
CREATE FUNCTION public.research_report_dates(p_offset integer DEFAULT 0) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.report_date DESC),'[]'::jsonb) FROM (
 SELECT report_date,window_start,window_end, jsonb_array_length(payload) AS source_count
 FROM ai_research.reports WHERE report_date <= (now() AT TIME ZONE 'Asia/Taipei')::date ORDER BY report_date DESC LIMIT 51 OFFSET greatest(coalesce(p_offset,0),0)) x
$$;
CREATE FUNCTION public.research_archive(p_offset integer DEFAULT 0,p_query text DEFAULT '',p_category text DEFAULT '') RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.covered DESC,x.rank NULLS LAST,x.id),'[]'::jsonb) FROM (
 SELECT i.id,i.title,i.zh,i.url,i.source,i.published,i.topics,
 coalesce(ri.note,i.note) AS note, coalesce(ri.report_date,i.first_covered) AS covered,
 ri.report_date,ri.rank,ri.category,ri.update_reason
 FROM ai_research.items i LEFT JOIN ai_research.report_items ri ON ri.item_id=i.id
 WHERE (coalesce(p_category,'')='' OR ri.category=p_category)
 AND (coalesce(p_query,'')='' OR strpos(lower(concat_ws(' ',i.title,i.zh,i.source,i.note,ri.note,array_to_string(i.topics,' '))),lower(left(p_query,200)))>0)
 ORDER BY covered DESC,ri.rank NULLS LAST,i.id LIMIT 51 OFFSET greatest(coalesce(p_offset,0),0)) x
$$;
REVOKE ALL ON FUNCTION public.research_access(),public.research_report(date),public.research_report_dates(integer),public.research_archive(integer,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.research_access(),public.research_report(date),public.research_report_dates(integer),public.research_archive(integer,text,text) TO authenticated;
