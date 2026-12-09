-- The PL/pgSQL FSRS-6 port must reproduce ts-fsrs (tests/fixtures/fsrs_vectors.json) step by step.
\set vectors `cat tests/fixtures/fsrs_vectors.json`
create temp table vec as select :'vectors'::jsonb as j;
do $$
declare
  root jsonb := (select j from vec);
  j jsonb;
  w float8[];
  seq jsonb; step jsonb;
  s float8; d float8; r float8; st record;
  n integer := 0; i integer;
begin
  if array(select jsonb_array_elements_text(root -> 'weights')::float8) <> private.fsrs_default_weights() then
    raise exception 'default weights differ from ts-fsrs'; end if;
  for j in select root union all select root -> 'custom' loop
  w := array(select jsonb_array_elements_text(j -> 'weights')::float8);
  for seq in select * from jsonb_array_elements(j -> 'sequences') loop
    s := null; d := null; i := 0;
    for step in select * from jsonb_array_elements(seq) loop
      i := i + 1;
      if s is not null then
        r := private.fsrs_retrievability((step ->> 't')::float8, s, w);
        if abs(r - (step ->> 'r')::float8) > 1e-7 then
          raise exception 'seq % step %: r % vs %', n, i, r, step ->> 'r'; end if;
      end if;
      select * into st from private.fsrs_step(s, d, (step ->> 't')::float8, (step ->> 'grade')::int, w);
      s := st.new_s; d := st.new_d;
      if abs(s - (step ->> 's')::float8) > 1e-6 * greatest(1, s) or abs(d - (step ->> 'd')::float8) > 1e-6 then
        raise exception 'seq % step %: s,d = %,% expected %,%', n, i, s, d, step ->> 's', step ->> 'd'; end if;
      if private.fsrs_interval(s, 0.9, w) <> (step ->> 'i90')::int
         or private.fsrs_interval(s, 0.85, w) <> (step ->> 'i85')::int then
        raise exception 'seq % step %: interval %/% expected %/%', n, i, private.fsrs_interval(s, 0.9, w),
          private.fsrs_interval(s, 0.85, w), step ->> 'i90', step ->> 'i85'; end if;
    end loop;
    n := n + 1;
  end loop;
  end loop;
  if n < 600 then raise exception 'only % sequences checked', n; end if;
end $$;
