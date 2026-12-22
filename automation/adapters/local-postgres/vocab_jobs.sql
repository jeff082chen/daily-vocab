begin;
create role vocab_editor login noinherit;
create role research_editor login noinherit;
create role fsrs_trainer login noinherit;
grant usage on schema private to vocab_editor,fsrs_trainer;
grant usage on schema ai_research to research_editor;
grant select on public.words,public.days to vocab_editor;
create policy editor_read on public.words for select to vocab_editor using(true);
create policy editor_read on public.days for select to vocab_editor using(true);
grant select(user_id,weights_meta) on public.user_settings to fsrs_trainer;
create policy trainer_read on public.user_settings for select to fsrs_trainer using(true);
do $$ declare f record; t text; begin
 for f in select oid::regprocedure as fn,proname from pg_proc where pronamespace='private'::regnamespace loop
 if f.proname in ('scheduler_context','publish_day','check_source','check_word','check_url','check_comprehension','fulfill_request','save_clinic','require_text','slugify','url_domain','taipei_today','taipei_day') then execute format('grant execute on function %s to vocab_editor',f.fn);end if;
 if f.proname in ('set_user_weights','user_weights','fsrs_training_data','fsrs_weights_valid') then execute format('grant execute on function %s to fsrs_trainer',f.fn);end if;
 end loop;
 foreach t in array array['runs','items','reports','report_items'] loop
 execute format('grant select,insert,update on ai_research.%I to research_editor',t);
 execute format('create policy research_local on ai_research.%I to research_editor using(true) with check(true)',t);
 end loop;
end $$;
grant usage,select on all sequences in schema ai_research to research_editor;
grant execute on function ai_research.save_report(uuid,date,date,date,text,jsonb) to research_editor;
grant execute on function ai_research.save_issue(uuid,date,date,date,jsonb),ai_research.issue_problems(date,jsonb),
 ai_research.render_issue(date,date,jsonb),ai_research.render_coverage(jsonb),ai_research.coverage_directions() to research_editor;
commit;
