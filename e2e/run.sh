#!/usr/bin/env bash
# Device-matrix UX run for Ball Knowledge. See e2e/README.md.
#
#   e2e/run.sh                                   # build the working tree, all devices
#   DEVICES=iphone-se,desktop-1920 e2e/run.sh    # subset (ids, globs like iphone-*, or phone|tablet|desktop|webkit)
#   REF=HEAD e2e/run.sh                          # test a git ref (git archive into /tmp) instead of the working tree
#   APP_SRC=/some/dir e2e/run.sh                 # test another source checkout
#   BASE_URL=https://staging-ball-knowledge.sprimate.com/ e2e/run.sh   # test a deployed URL (no build)
#
# FORCE_DEVICE_WIDTH=1 rewrites <meta viewport> to width=device-width (diagnostic: what breaks under a zoom-out).
# Other env: WORKERS (default 3), SEED, FULLPAGE=1, SIM_TIMEOUT_S, MAX_SEASONS, STRICT=1, KEEP_OUT=1, OUT_DIR.
set -euo pipefail
E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "${E2E_DIR}/.." && pwd)"
IMAGE="${IMAGE:-mcr.microsoft.com/playwright:v1.56.0-noble}"

APP_SRC="${APP_SRC:-}"
tmp=""
if [[ -n "${REF:-}" ]]; then
  tmp="$(mktemp -d /tmp/bk-e2e-src.XXXXXX)"
  git -C "${REPO}" archive "${REF}" | tar -x -C "${tmp}"
  APP_SRC="${tmp}"
  echo "== testing git ref ${REF} (extracted to ${tmp})"
fi
APP_SRC="${APP_SRC:-${REPO}}"
OUT="${OUT_DIR:-${E2E_DIR}/out}"
mkdir -p "${OUT}"

status=0
docker run --rm -u 0 --init --ipc=host \
  -v "${APP_SRC}":/app-src:ro \
  -v "${E2E_DIR}":/e2e-src:ro \
  -v "${OUT}":/out \
  -v bk-e2e-npm-cache:/root/.npm \
  -e DEVICES -e BASE_URL -e WORKERS -e SEED -e FULLPAGE -e SIM_TIMEOUT_S -e MAX_SEASONS -e STRICT -e KEEP_OUT \
  -e TEST_TIMEOUT_MIN -e FORCE_DEVICE_WIDTH \
  "${IMAGE}" bash /e2e-src/scripts/in-container.sh || status=$?

[[ -n "${tmp}" ]] && rm -rf "${tmp}"
echo "== results: ${OUT}/summary.md  ${OUT}/report.json  ${OUT}/index.html"
exit "${status}"
