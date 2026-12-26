#!/bin/bash
set -eu
/usr/local/bin/docker exec webmaster-vocabdb-1 psql -XAtq -U research_editor -d postgres -v ON_ERROR_STOP=1 -c "select json_build_object('wakeAgent',coalesce((now() at time zone 'Asia/Taipei')::date >= max(window_end)+5,true),'lastWindowEnd',max(window_end),'nextDate',max(window_end)+5) from ai_research.reports;"
