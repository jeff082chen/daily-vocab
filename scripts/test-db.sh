#!/usr/bin/env bash
# Builds a throw-away database from the migrations and runs tests/db/*.test.sql against it.
# Uses the standard PG* environment variables (PGHOST, PGUSER, ...). Needs a superuser.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${TEST_DB:-vocab_test}"
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -d "$DB")

dropdb --if-exists "$DB" 2>/dev/null
createdb "$DB"
"${PSQL[@]}" -f tests/db/supabase_stub.sql
migrations=(supabase/migrations/*.sql)
"${PSQL[@]}" -f "${migrations[0]}"                     # v1 baseline
"${PSQL[@]}" -f "${LEGACY_FIXTURE:-tests/db/legacy_fixture.sql}"   # v1 data to migrate
for m in "${migrations[@]:1}"; do "${PSQL[@]}" -f "$m"; done

status=0
for t in tests/db/*.test.sql; do
  if "${PSQL[@]}" -f "$t" >/tmp/vocab_test.out 2>&1; then
    echo "ok   $t"
  else
    echo "FAIL $t"; cat /tmp/vocab_test.out; status=1
  fi
done
exit $status
