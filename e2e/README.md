# Ball Knowledge device-matrix UX checks

Plays the whole game (difficulty, first-visit help, opening draft, every season, free agency, champion screen) on
phones, landscape phones, tablets and desktops. At every screen it takes a screenshot and audits it the way a user
would see it: is it zoomed out, does it scroll sideways, can every control be reached, is the main button on screen.

## Run

Needs only Docker; everything runs in `mcr.microsoft.com/playwright:v1.56.0-noble` (Node 22 and browsers, matches
`@playwright/test` 1.56.0 in `e2e/package.json`).

```sh
e2e/run.sh                                     # build the working tree, run every device
DEVICES=iphone-se,desktop-1920 e2e/run.sh      # subset
REF=HEAD e2e/run.sh                            # test a commit (git archive into /tmp), not the working tree
BASE_URL=https://staging-ball-knowledge.sprimate.com/ e2e/run.sh   # test a deployed site, no build
```

What `run.sh` does: mounts the app source and `e2e/` read-only, copies them into the container, runs
`npm ci && npx tsc && npx vite build --base=/`, serves `dist/` on `127.0.0.1:4173` (python `http.server`), installs
the e2e deps, runs Playwright, then `scripts/report.mjs`. The container runs as `-u 0` (rootless Docker), so results
land in the repo owned by `agent`. npm downloads are cached in the `bk-e2e-npm-cache` Docker volume.

`DEVICES` takes ids, globs (`iphone-*`), a class (`phone`, `phone-landscape`, `tablet`, `desktop`) or a browser
(`webkit`), comma-separated. Ids: `iphone-5`, `galaxy-s8`, `iphone-se`, `iphone-14`, `iphone-15-pro`, `pixel-7`,
`iphone-se-landscape`, `iphone-14-landscape`, `pixel-7-landscape`, `ipad-mini`, `ipad-pro-11-landscape`,
`desktop-1366`, `desktop-1920`, `desktop-2560`. The iPhone ones also exist as `<id>-webkit`; plain ids run in Chromium.
Device descriptors are Playwright's, so `isMobile`, touch, DPR, UA and the Safari/Chrome visible viewport are real
(an iPhone 15 Pro is 393x659: the screen minus browser bars).

Other env: `WORKERS` (parallel devices, default 3), `SEED` (default `E2EUX01`), `FULLPAGE=1` (also save full-page
shots), `SIM_TIMEOUT_S` (per season, default 420), `MAX_SEASONS` (default 10), `STRICT=1` (Playwright test fails on
any UX FAIL, not only on a broken flow), `KEEP_OUT=1` (don't wipe `out/` on a full run; subset runs only replace their
own device folders), `OUT_DIR`, `FORCE_DEVICE_WIDTH=1` (diagnostic: rewrites the page's `<meta viewport>` to
`width=device-width` before load, to see what breaks underneath a zoomed-out page; the summary is marked DIAGNOSTIC).

`text-clipped` (FAIL): any visible text cut off: `text-overflow: ellipsis` or `-webkit-line-clamp` actually truncating,
text overflowing an `overflow:hidden/clip` box, or a text line outside its clipping ancestor (or outside the viewport
when nothing can scroll it into view), a label sticking out of its own button/link/chip/badge, or a word broken across two lines (names may only
break at spaces or real hyphens). Text under 11px is a WARN, except player names the app shrank to fit
(`data-fitted`), which may go down to 10px (9px on screens under 360px).

`grid-align` (FAIL): in the free-agency pool every cell's first line (season · OVR) is a single line and the first
lines within a cost row line up (±2px).

`needless-scroll` (FAIL): any scroll container or the page that overflows by 1..64px without hiding at least 16px
of a control or a table/data cell, or whose out-of-view part is only plain text (no controls, no repeated data such as grid cells, rows or
stat tiles). Real content that doesn't fit (the last grid row on a 320x568 phone, a long box score) is fine.

Exit code: 0 all pass/warn, 1 some UX check failed, 2 some device couldn't finish the game.

A full run (22 device/browser combinations) takes a while: each device simulates 5 seasons. Use `DEVICES` while
iterating.

## Output (`e2e/out/`, gitignored)

- `summary.md`: device table (flow result, pass/warn/fail counts, runtime), failing checks across devices, per-device
  failures with the first concrete message (which element, how many px off screen).
- `report.json`: everything, per device and step: findings, metrics (layout width, visual scale, meta viewport,
  scroll sizes), console errors.
- `<device>/NN-step.png`: viewport screenshots, what the user sees at that moment. `<device>/contact.png|html`: all
  steps of a device with verdicts. `matrix.png|html`: key steps (rows devices, columns steps). `index.html` links them.

## The flow

Fresh context (empty localStorage), `?seed=$SEED`:
difficulty pick (casual) and/or first-visit help (`#help-done`), whichever appears;
draft screen; handicap `#multiplier` = 999 (opens `#settings-btn` first if the input is in a sheet, closes with
`#settings-close`), so the user team wins and the run reaches the champion screen in 5 seasons;
the $2 player at each position (tap cell, tap `[data-replace-slot=POS]`); help pages 1-3 via `#help-btn`;
`#submit-draft`; mid-simulation shot; season result (`#close-result`, or `#continue-to-draft`); standings and a team
box score (`[data-team]`, `#close-team-popup`); `#next-season`; free agency, compare view (select a pool player, then
deselect), `[data-age-up]`; repeat until `#champ-close` appears; champion top, scrolled, rosters
(`#tl-roster-toggle`); `#champ-close`; final screen.

Pool cells are found by `[data-select-player]` with `data-pos` / `data-cost`; without those it falls back to the
current grid (`.simple-grid > .sg-cell`, rows $5..$1, columns PG..C).

## Checks (every screenshot step)

| Check | Verdict | Rule |
|---|---|---|
| viewport | FAIL | `documentElement.clientWidth` equals the device width and `visualViewport.scale` is 1 (catches `<meta name=viewport content="width=1200">`) |
| overflow-x | FAIL | the page doesn't scroll sideways; lists the elements sticking out |
| reachable | FAIL | every visible button/link/input/pool cell/slot/standings row can be fully revealed by scrolling the page or its scroll container; not clipped by `overflow:hidden`, not outside a `position:fixed` box |
| primary | FAIL | the step's main action (`#submit-draft`, `#next-season`, `#close-result`, `#help-done`, `#champ-close`, `#close-team-popup`, ...) is fully inside the visible viewport right now, without scrolling, and not covered. Assign/replace after selecting a player is checked the same way as WARN |
| modal | FAIL | an open overlay's panel fits the viewport (long content scrolls inside it) |
| covered | FAIL | `elementFromPoint` at the centre of each on-screen target hits that target (e.g. not under a sticky bar) |
| tap | FAIL | Playwright couldn't tap/click the control the flow needs (covered: "X intercepts pointer events", or outside the viewport). The click is then dispatched so the run continues. Skipped in WebKit while the page is zoomed (Playwright WebKit can't hit-test a scaled page) |
| console | FAIL | console errors, page errors, failed requests since the previous step |
| touch-target | WARN | touch devices: targets under 32x32 effective CSS px |
| font-size | WARN | touch devices: text under 11 effective CSS px |

When an overlay covers the screen, only the overlay's contents are audited (the page behind it is inert for the user).
"Effective" sizes multiply by the visual scale, so a zoomed-out page reports what the finger and eye actually get.
