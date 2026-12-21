#!/usr/bin/env bash
# Runs inside mcr.microsoft.com/playwright:v1.56.0-noble (started by e2e/run.sh).
#   /app-src  app source (read-only)      /e2e-src  this e2e dir (read-only)      /out  results (writable)
set -euo pipefail
export CI=1 npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false

mkdir -p /work/app /work/e2e

if [[ -z "${BASE_URL:-}" ]]; then
  echo "== building app from source"
  tar -C /app-src --exclude=./node_modules --exclude=./.git --exclude=./.worktrees --exclude=./ml \
      --exclude=./e2e --exclude=./dist -cf - . | tar -C /work/app -xf -
  cd /work/app
  npm ci --loglevel=error
  npx tsc
  npx vite build --base=/ --logLevel warn
  (cd dist && exec python3 -m http.server 4173 --bind 127.0.0.1 >/tmp/http.log 2>&1) &
  export BASE_URL=http://127.0.0.1:4173/
  python3 - <<'EOF'
import time, urllib.request
for _ in range(100):
    try:
        urllib.request.urlopen("http://127.0.0.1:4173/", timeout=2); break
    except Exception: time.sleep(0.2)
else: raise SystemExit("static server did not start")
EOF
fi
echo "== testing ${BASE_URL}"

tar -C /e2e-src --exclude=./node_modules --exclude=./out --exclude=./test-results -cf - . | tar -C /work/e2e -xf -
cd /work/e2e
npm ci --loglevel=error

if [[ -z "${DEVICES:-}" && -z "${KEEP_OUT:-}" ]]; then
  find /out -mindepth 1 -delete 2>/dev/null || true
fi

pw=0
OUT_DIR=/out PW_RESULTS_DIR=/tmp/pw-results npx playwright test || pw=$?

rep=0
OUT_DIR=/out node scripts/report.mjs || rep=$?
echo "== playwright exit ${pw}, report exit ${rep} (0 all pass, 1 UX failures, 2 flow broke)"
if [[ ${rep} -ne 0 ]]; then exit ${rep}; fi
exit ${pw}
