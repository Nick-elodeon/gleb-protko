#!/usr/bin/env bash
# Before every ship: types, affected tests, copy/i18n checks. Usage: bash deploy/preship.sh   (needs node_modules)
set -uo pipefail
fail=0
flock /tmp/tsc.lock env NODE_OPTIONS=--max-old-space-size=6000 npx tsc --noEmit -p . || fail=1
CH=$(git diff --name-only HEAD~1 2>/dev/null)
T="tests/estimates-bar-layout.test.tsx"
echo "$CH" | grep -q "src/components/estimates\|src/lib/estimates" && T="$T $(ls tests/estimate*.ts tests/estimate*.tsx 2>/dev/null | grep -v '\-db' | tr '\n' ' ')"
npx vitest run $T || fail=1
node scripts/lint-copy.mjs || fail=1
echo "preship exit $fail (known failures: estimates-ux-chips «рисунок +0,50», i18n-parity, DB tests without Postgres)"
exit $fail
