import "./styles.css";
import { LEAGUES, POSITIONS, emptyRoster, generatePlayers, rosterCost, buildTierPool, pickCpuTeams } from "./data";
import { getRealTeamRecord } from "./nbaLoader";
import { loadNBAData, teamAbbr, isNBADataLoaded, getAllDataPlayers, RealPlayer, getNextSeasonPlayer, getTierWinPctRanges } from "./nbaLoader";
import { Rng } from "./rng";
import { simulateSeason, simulateSeasonPossession } from "./sim";
import { DraftMode, DraftPick, Player, PlayerSeasonLine, Position, Roster, SeasonBoxStats, SeasonRecord, SortKey, Standing, Team } from "./types";
import { icons } from "./ui/icons";
import { esc, ordinal } from "./ui/format";
import { fitNames, pname } from "./ui/names";
import { captureUi, restoreUi } from "./ui/dom";

type GameState = {
  seed: string;
  rng: Rng;
  usedNames: Set<string>;
  leagueIndex: number;
  seasonYear: number;
  discountPoints: number;
  budget: number;
  draftMode: DraftMode;
  draftPool: Player[];
  teams: Team[];
  userRoster: Roster;
  pendingPicks: DraftPick[];
  standings: Standing[];
  selectedTeamId: string;
  filter: Position | "ALL";
  sortKey: SortKey;
  sortDirection: "asc" | "desc";
  status: string;
  isSimulating: boolean;
  completed: boolean;
  viewMode: "draft" | "standings" | "data";
  draftViewMode: "simple" | "advanced";
  statsMode: "pg" | "p36";
  costFilter: number[];
  multiplier: number;
  selectedPlayerId: string | null;
  seasonHistory: SeasonRecord[];
  pendingResult: SeasonRecord | null;
  lastRecord: { wins: number; losses: number } | null;
  seasonBoxStats: SeasonBoxStats | null;
  teamPopupId: string | null;
  ageUpUsed: boolean;           // one Age Up allowed per free agency period
  selectedRosterSlot: Position | null;  // tracks which roster slot is "selected" for stat display
  agedUpSlots: Set<Position>;   // slots that have been aged up this free agency period
  pendingLeagueChange: boolean;
  difficulty: "casual" | "competitive" | "elite";
  lowestDifficulty: "casual" | "competitive" | "elite";
  difficultyChosen: boolean;
  difficultyEverChanged: boolean;
  maxHandicap: number;
  championOverlayDismissed: boolean;
  helpOpen: boolean;
  helpPage: 1 | 2 | 3;
  timerStartWall: number;
  timerPausedMs: number;
  timerPauseStartWall: number | null;
  timerFinalMs: number | null;
};

const TEAM_NAMES = [
  "Baltimore Glass", "Tacoma Tempo", "Reno Range", "Albany Five", "Boise Baseline",
  "Omaha Motion", "Tulsa Touch", "Fresno Flight", "Dayton Drop", "Akron Arc",
  "Mesa Mismatch", "Salem Screen", "Toledo Trees", "Boulder Bounce", "Mobile Money",
  "Spokane Switch", "Wichita Wings", "Laredo Lift", "Madison Math", "Hampton Heat",
  "Lincoln Lob", "Trenton Twist", "Eugene Elbow", "Aurora Angle", "Durham Drive",
  "Plano Pace", "Irvine Iron", "Corpus Cut", "Modesto Motion", "Yonkers Yard"
];

let state = newGame(seedFromUrl());

function newGame(seed: string): GameState {
  const rng = new Rng(seed);
  const usedNames = new Set<string>();
  const draftPool = buildTierPool(0, rng);
  return {
    seed,
    rng,
    usedNames,
    leagueIndex: 0,
    seasonYear: 1,
    discountPoints: 0,
    budget: 10,
    draftMode: "initial",
    draftPool,
    teams: [],
    userRoster: emptyRoster(),
    pendingPicks: [],
    standings: [],
    selectedTeamId: "user",
    filter: "ALL",
    sortKey: "normalizedRating",
    sortDirection: "desc",
    status: "Pick exactly 5 players and fit the G-League budget.",
    isSimulating: false,
    completed: false,
    viewMode: "draft",
    draftViewMode: "simple",
    statsMode: "pg",
    costFilter: [],
    multiplier: 0,
    selectedPlayerId: null,
    seasonHistory: [],
    pendingResult: null,
    lastRecord: null,
    seasonBoxStats: null,
    teamPopupId: null,
    ageUpUsed: false,
    selectedRosterSlot: null,
    agedUpSlots: new Set<Position>(),
    pendingLeagueChange: false,
    difficulty: (localStorage.getItem("difficulty") as "casual" | "competitive" | "elite" | null) ?? "casual",
    lowestDifficulty: "elite",
    difficultyChosen: false,
    difficultyEverChanged: false,
    maxHandicap: 0,
    championOverlayDismissed: false,
    helpOpen: localStorage.getItem("helpSeen") !== "1",
    helpPage: 1 as 1 | 2 | 3,
    timerStartWall: Date.now(),
    timerPausedMs: 0,
    timerPauseStartWall: localStorage.getItem("helpSeen") !== "1" ? Date.now() : null,
    timerFinalMs: null,
  };
}

function seedFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get("seed") || Math.random().toString(36).slice(2, 10).toUpperCase();
}

const TIMER_MAX_MS = 999 * 60000 + 59000;

function getTimerMs(): number {
  const pauseActive = state.timerPauseStartWall != null ? Date.now() - state.timerPauseStartWall : 0;
  const elapsed = Date.now() - state.timerStartWall - state.timerPausedMs - pauseActive;
  return Math.min(Math.max(elapsed, 0), TIMER_MAX_MS);
}

function formatTimer(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = Math.min(Math.floor(totalSec / 60), 999);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function difficultyRank(d: "casual" | "competitive" | "elite"): number {
  return d === "casual" ? 0 : d === "competitive" ? 1 : 2;
}

// ===========================================================================
// Presentation layer (mobile-first). Everything below until "Game logic" only
// renders state and wires DOM events to the unchanged state transitions.
// ===========================================================================

type Difficulty = "casual" | "competitive" | "elite";

/** Pure UI state: never read by game logic. */
const ui = {
  settingsOpen: false,
  focusPos: null as Position | null,
  tlRosters: false,
  simPlayed: 0,
  simTotal: 0,
  openKeys: new Set<string>(),
};
let nextOpenKeys = new Set<string>();

/** Returns " is-entering" the first render an overlay appears, so open animations don't replay on re-render. */
function entering(key: string): string {
  nextOpenKeys.add(key);
  return ui.openKeys.has(key) ? "" : " is-entering";
}

const DIFF_INFO: Record<Difficulty, { name: string; tag: string; desc: string }> = {
  casual: { name: "Casual", tag: "Stats + OVR", desc: "See player stats and OVR ratings. Best for learning the game." },
  competitive: { name: "Competitive", tag: "Stats only", desc: "Stats visible, OVR hidden. You know the numbers but not the score." },
  elite: { name: "Elite", tag: "Blind", desc: "Nothing shown. Build your roster completely blind." },
};

const LEAGUE_SHORT = ["G-League", "NBA", "All-Star", "HOF", "GOAT"];

function render(): void {
  const app = document.querySelector<HTMLDivElement>("#app");
  if (!app) return;
  const snap = captureUi(app);
  nextOpenKeys = new Set();
  if (!state.difficultyChosen) {
    app.innerHTML = renderDifficultyPick();
    ui.openKeys = nextOpenKeys;
    wireDifficultyPick();
    restoreUi(app, snap);
    return;
  }
  app.innerHTML = renderApp();
  ui.openKeys = nextOpenKeys;
  wireEvents();
  syncActionBarHeight();
  applyInert(app);
  fitNames(app);
  restoreUi(app, snap);
}

// ---------------------------------------------------------------------------
// Difficulty pick
// ---------------------------------------------------------------------------

function renderDifficultyPick(): string {
  const last = localStorage.getItem("difficulty");
  return `
    <main class="pick-screen" data-scroll-key="pick">
      <div class="pick-inner">
        <div class="pick-hero">
          <span class="logo logo-lg" aria-hidden="true">BK</span>
          <h1>Ball Knowledge</h1>
          <p class="tagline">Build a five-man roster from real NBA seasons and climb from the G-League to the GOAT tier.</p>
        </div>
        <h2 class="pick-title">Choose your difficulty</h2>
        <div class="pick-cards">
          ${(["casual", "competitive", "elite"] as Difficulty[]).map((d) => `
            <button type="button" class="pick-card pick-${d}" data-pick-diff="${d}">
              <span class="pick-card-top">
                <span class="pick-name">${DIFF_INFO[d].name}</span>
                <span class="pick-tag">${DIFF_INFO[d].tag}</span>
              </span>
              <span class="pick-desc">${DIFF_INFO[d].desc}</span>
              ${last === d ? `<span class="pick-last">Last played</span>` : ""}
              <span class="pick-go">${icons.arrowRight(18)}</span>
            </button>
          `).join("")}
        </div>
      </div>
    </main>
  `;
}

function wireDifficultyPick(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-pick-diff]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const d = btn.dataset.pickDiff as "casual" | "competitive" | "elite";
      state.difficulty = d;
      state.lowestDifficulty = d;
      state.difficultyChosen = true;
      localStorage.setItem("difficulty", d);
      render();
    });
  });
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------

function renderApp(): string {
  const detail = renderDetail();
  const viewClass = state.viewMode === "draft" ? "view-draft" : "view-standings";
  return `
    <div class="app ${viewClass} diff-${state.difficulty}">
      ${renderTopbar()}
      <main class="content" data-scroll-key="content">
        <div class="content-inner">
          ${renderLadder()}
          ${renderStatus()}
          <div class="board">
            ${renderRosterPanel()}
            ${state.viewMode === "draft" ? renderPoolPanel() : renderStandingsPanel()}
            ${detail.html}
          </div>
        </div>
      </main>
      ${renderActionBar()}
      ${detail.open ? `<div class="sheet-backdrop${entering("detail-backdrop")}" id="detail-backdrop"></div>` : ""}
      ${state.completed && !state.championOverlayDismissed ? renderChampionshipOverlay() : state.pendingResult ? renderSeasonResultOverlay(state.pendingResult) : ""}
      ${state.teamPopupId ? renderTeamPopup(state.teamPopupId) : ""}
      ${ui.settingsOpen ? renderSettings() : ""}
      ${state.helpOpen ? renderHelpPanel() : ""}
    </div>
  `;
}

function renderTopbar(): string {
  const league = LEAGUES[state.leagueIndex];
  return `
    <header class="topbar">
      <div class="brand">
        <span class="logo" aria-hidden="true">BK</span>
        <div class="brand-text">
          <span class="brand-name">Ball Knowledge</span>
          <span class="brand-sub"><span class="nowrap">Season ${state.seasonYear} ·</span> <span class="nowrap">${league.name}</span></span>
        </div>
      </div>
      <div class="topbar-tools">
        <span class="top-meta" title="Seed">Seed <b>${esc(state.seed)}</b></span>
        <span class="top-meta" title="Difficulty">${DIFF_INFO[state.difficulty].name}</span>
        <span class="timer" title="Run time (paused while help is open)">${icons.clock(16)}<span id="timer-display">${formatTimer(getTimerMs())}</span></span>
        <button id="help-btn" class="icon-btn" type="button" aria-label="How to play" title="How to play">${icons.help()}</button>
        <button id="settings-btn" class="icon-btn" type="button" aria-label="Settings" title="Settings" aria-haspopup="dialog" aria-expanded="${ui.settingsOpen}">${icons.gear()}</button>
      </div>
    </header>
  `;
}

function renderLadder(): string {
  const idx = state.leagueIndex;
  return `
    <nav class="ladder" aria-label="League ladder">
      <ol>
        ${LEAGUES.map((l, i) => `
          <li class="ladder-step${i < idx ? " is-done" : ""}${i === idx ? " is-active" : ""}"${i === idx ? ` aria-current="step"` : ""}>
            <span class="ladder-dot" aria-hidden="true"></span>
            <span class="ladder-name"><span class="long">${l.name}</span><span class="short">${LEAGUE_SHORT[i]}</span></span>
          </li>
        `).join("")}
      </ol>
    </nav>
  `;
}

function renderStatus(): string {
  const text = state.completed ? `GOAT status achieved in ${state.seasonYear - 1} seasons.` : state.status;
  return `<p class="status${state.isSimulating ? " is-live" : ""}" role="status" aria-live="${state.isSimulating ? "off" : "polite"}">${esc(text)}</p>`;
}

// ---------------------------------------------------------------------------
// Roster
// ---------------------------------------------------------------------------

function renderRosterPanel(): string {
  const filled = POSITIONS.filter((slot) => projectedRoster()[slot]).length;
  const sub = state.viewMode === "draft"
    ? `${filled}/5 filled · tap a slot for options`
    : "Roster locked for the season";
  return `
    <section class="panel roster-panel" aria-labelledby="roster-title">
      <div class="panel-head">
        <h2 id="roster-title">Your Team</h2>
        <span class="panel-sub">${sub}</span>
      </div>
      <div class="slots">${POSITIONS.map((slot) => renderSlot(slot)).join("")}</div>
    </section>
  `;
}

function slotCostHtml(player: Player, discount: number): string {
  if (discount > 0) {
    return `<s class="cost-was">$${player.cost}</s> <span class="cost-now cost-green">$${Math.max(0, player.cost - discount)}</span>`;
  }
  const nat = (player as any).naturalCost;
  if (nat != null) {
    const cheaper = player.cost < nat;
    return `<s class="cost-was">$${nat}</s> <span class="cost-now ${cheaper ? "cost-green" : "cost-red"}">$${player.cost}</span>`;
  }
  return `<span class="cost-now">$${player.cost}</span>`;
}

function slotInfo(slot: Position) {
  const pick = state.pendingPicks.find((item) => item.slot === slot);
  const player = pick?.player ?? state.userRoster[slot];
  const discount = pick?.discount ?? 0;
  const usedDiscounts = state.pendingPicks.reduce((total, item) => total + item.discount, 0);
  const remainingDiscounts = state.discountPoints - usedDiscounts;
  const canToggleOn = discount === 0 && remainingDiscounts > 0 && !!pick && pick.player.cost > 0;
  const showDiscountToggle = !!pick && state.discountPoints > 0 && (discount > 0 || canToggleOn);
  const willReset = !!pick && !!state.userRoster[slot];
  // Age Up: available on freeAgency (not initial), not yet used this period,
  // player has a next season in dataset, and the slot isn't already pending replacement.
  const rosterPlayer = state.userRoster[slot];
  const rp = rosterPlayer as unknown as RealPlayer;
  const canAgeUp = state.draftMode === "freeAgency"
    && state.viewMode === "draft"
    && !state.agedUpSlots.has(slot)
    && !pick
    && !!rosterPlayer
    && !!rp.bbrefId
    && !!getNextSeasonPlayer(rp, rosterPlayer.cost);
  return { pick, player, discount, showDiscountToggle, willReset, canAgeUp };
}

function renderSlot(slot: Position): string {
  const { pick, player, discount, showDiscountToggle, canAgeUp } = slotInfo(slot);
  const selectedPlayer = state.viewMode === "draft" && state.selectedPlayerId ? state.draftPool.find((p) => p.id === state.selectedPlayerId) : null;
  const eligible = !!selectedPlayer && selectedPlayer.positions.includes(slot) && state.draftMode !== "complete";
  const isSlotSelected = state.selectedRosterSlot === slot;
  const rp = player as unknown as RealPlayer | null;
  const flags: string[] = [];
  if (pick) flags.push(`<span class="flag flag-new" title="New signing (not locked in yet)">New</span>`);
  // Age badge (top-right). With an up-arrow when Age Up is available for this slot; marked after aging up.
  if (player && rp?.age != null) {
    if (state.agedUpSlots.has(slot)) flags.push(`<span class="age-badge is-aged" title="Aged up this offseason (age ${rp.age})">${rp.age}${icons.check(11)}</span>`);
    else if (canAgeUp) flags.push(`<span class="age-badge can-age" title="Age ${rp.age}: Age Up available (tap the tile)">${rp.age}${icons.arrowUp(11)}</span>`);
    else flags.push(`<span class="age-badge" title="Age ${rp.age}">${rp.age}</span>`);
  }
  const discFlag = discount > 0
    ? `<span class="flag flag-disc" title="Discount applied">−$${discount}</span>`
    : showDiscountToggle ? `<span class="flag flag-disc-avail" title="Discount available (tap the tile)">${icons.tag(12)}</span>` : "";
  const classes = [
    "slot",
    player ? "is-filled" : "is-empty",
    pick ? "is-pending" : "",
    isSlotSelected ? "is-selected" : "",
    eligible ? "is-eligible" : "",
    ui.focusPos === slot ? "is-focus" : "",
  ].filter(Boolean).join(" ");
  const label = player ? `${slot}: ${player.fullName}, $${Math.max(0, player.cost - discount)}` : `${slot}: open slot`;
  return `
    <button type="button" class="${classes}" data-slot-click="${slot}" aria-label="${esc(label)}" aria-pressed="${isSlotSelected}">
      <span class="slot-head"><span class="slot-pos">${slot}</span>${flags.length ? `<span class="slot-flags">${flags.join("")}</span>` : ""}</span>
      ${player
        ? `<span class="slot-body">
            ${pname(player.fullName, "slot-name")}
            <span class="slot-meta"><span class="slot-season">${seasonLabel(player.seasonYear)}</span><span class="slot-cost">${slotCostHtml(player, discount)}</span>${discFlag}${state.difficulty === "casual" ? `<span class="slot-ovr">${player.normalizedRating}</span>` : ""}</span>
          </span>`
        : `<span class="slot-body"><span class="slot-empty">${eligible ? "Assign here" : "Open"}</span></span>`}
    </button>
  `;
}

// ---------------------------------------------------------------------------
// Free agency pool (5 x 5 grid: cost rows x positions)
// ---------------------------------------------------------------------------

/** Effective roster cost if `player` were assigned to `slot` (mirrors draftPlayer + effectiveRosterCost, no mutation). */
function costIfAssigned(player: Player, slot: Position): number {
  const picks: DraftPick[] = state.pendingPicks
    .filter((pick) => pick.slot !== slot && pick.player.id !== player.id)
    .concat([{ slot, player, discount: 0 }]);
  const roster = { ...state.userRoster };
  for (const pick of picks) roster[pick.slot] = pick.player;
  const discounts = new Map(picks.map((pick) => [pick.player.id, pick.discount]));
  return Object.values(roster).reduce((total, p) => p ? total + Math.max(0, p.cost - (discounts.get(p.id) ?? 0)) : total, 0);
}

function renderPoolPanel(): string {
  const locked = state.draftMode === "complete";
  return `
    <section class="panel pool-panel" aria-labelledby="pool-title">
      <div class="panel-head">
        <h2 id="pool-title">Free Agency</h2>
        <span class="pool-legend" aria-hidden="true">
          <span><i class="lg lg-assigned"></i>Signed</span>
          <span><i class="lg lg-over"></i>Over budget</span>
        </span>
      </div>
      ${locked ? `<div class="empty-state">Draft locked. Season is simulating.</div>` : renderPoolGrid()}
    </section>
  `;
}

function renderPoolGrid(): string {
  const colHeads = POSITIONS.map((p) => `<div class="pool-head${ui.focusPos === p ? " is-focus" : ""}" role="columnheader">${p}</div>`).join("");
  const rows = [5, 4, 3, 2, 1].map((cost) => {
    const cells = POSITIONS.map((pos) => {
      const player = state.draftPool.find((p) => p.positions[0] === pos && p.cost === cost);
      const focus = ui.focusPos === pos ? " is-focus" : "";
      if (!player) return `<div class="cell cell-empty${focus}" role="gridcell" aria-label="No player">—</div>`;
      const isSelected = state.selectedPlayerId === player.id;
      const assigned = state.pendingPicks.find((pk) => pk.player.id === player.id);
      const over = !assigned && costIfAssigned(player, pos) > state.budget;
      const rp = player as unknown as RealPlayer;
      const cls = [
        "cell",
        isSelected ? "is-selected" : "",
        assigned ? "is-assigned" : "",
        over ? "is-over" : "",
      ].filter(Boolean).join(" ") + focus;
      const label = `${player.fullName}, ${seasonLabel(player.seasonYear)}, ${player.positions.join("/")}, $${cost}${over ? ", over budget" : ""}${assigned ? `, signed at ${assigned.slot}` : ""}`;
      return `
        <button type="button" class="${cls}" role="gridcell" data-select-player="${player.id}" data-pos="${pos}" data-cost="${cost}" aria-label="${esc(label)}" aria-pressed="${isSelected}">
          <span class="cell-top"><span class="cell-meta">${seasonLabel(player.seasonYear)}${rp.age != null ? `<span class="cell-age"> · ${rp.age}</span>` : ""}</span>${state.difficulty === "casual" ? `<span class="cell-ovr">${player.normalizedRating}<small> OVR</small></span>` : ""}</span>
          ${pname(player.fullName, "cell-name")}
          ${assigned ? `<span class="cell-badge" title="Signed at ${assigned.slot}">${icons.check(12)}</span>` : ""}
        </button>
      `;
    }).join("");
    return `<div class="pool-cost" role="rowheader">$${cost}</div>${cells}`;
  }).join("");
  return `
    <div class="pool" role="grid" aria-label="Free agent pool by cost and position">
      <div class="pool-corner" aria-hidden="true"></div>
      ${colHeads}
      ${rows}
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Standings
// ---------------------------------------------------------------------------

function standingsLeagueIndex(): number {
  if (state.isSimulating || state.seasonHistory.length === 0) return state.leagueIndex;
  return state.seasonHistory[state.seasonHistory.length - 1].leagueIndex;
}

function renderStandingsPanel(): string {
  const leagueIdx = standingsLeagueIndex();
  const leagueName = LEAGUES[leagueIdx].name;
  const canOpen = !!state.seasonBoxStats;
  return `
    <section class="panel standings-panel" aria-labelledby="standings-title">
      <div class="panel-head">
        <h2 id="standings-title">${leagueName} Standings</h2>
        <span class="panel-sub">${canOpen ? "Tap a team for its box score" : state.isSimulating ? "Live" : ""}</span>
      </div>
      ${renderStandings(leagueIdx)}
    </section>
  `;
}

function renderStandings(leagueIdx: number): string {
  if (state.standings.length === 0) {
    return `<div class="empty-state">Standings appear as the season simulates.</div>`;
  }
  const maxWins = Math.max(...state.standings.map((standing) => standing.wins), 1);
  const total = state.standings.length;
  const isGoat = leagueIdx === LEAGUES.length - 1;
  return `
    <ol class="standings">
      ${state.standings.map((standing, index) => {
        const team = state.teams.find((item) => item.id === standing.teamId);
        const width = Math.max(4, (standing.wins / maxWins) * 100);
        const rank = index + 1;
        const zone = isGoat ? (rank === 1 ? "zone-champ" : "") : rank <= 4 ? "zone-up" : leagueIdx > 0 && rank > total - 4 ? "zone-down" : "";
        const isUser = standing.teamId === "user";
        const cls = ["standing", zone, isUser ? "is-user" : "", standing.teamId === state.selectedTeamId ? "is-active" : ""].filter(Boolean).join(" ");
        return `
          <li>
            <button type="button" class="${cls}" data-team="${standing.teamId}">
              <span class="st-rank">${rank}</span>
              <span class="st-main">
                <span class="st-name">${esc(team?.name ?? "Team")}</span>
                <span class="st-bar" aria-hidden="true"><i style="width:${width}%"></i></span>
              </span>
              <span class="st-rec">${standing.wins}–${standing.losses}</span>
            </button>
          </li>
        `;
      }).join("")}
    </ol>
    <div class="standings-legend" aria-hidden="true">
      ${isGoat ? `<span><i class="lg lg-champ"></i>1st wins the title</span>` : `<span><i class="lg lg-up"></i>Top 4 promoted</span>${leagueIdx > 0 ? `<span><i class="lg lg-down"></i>Bottom 4 demoted</span>` : ""}`}
      <span><i class="lg lg-user"></i>Your team</span>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Detail panel / sheet (player compare, slot options)
// ---------------------------------------------------------------------------

function pct(made: number, att: number): string {
  return att > 0 ? (made / att * 100).toFixed(1) : "—";
}

function statRows(player: Player): [string, string | number][] {
  const s = displayStats(player);
  const rp = player as unknown as RealPlayer;
  return [
    ["POS", player.positions.join("/")],
    ["Age", rp.age ?? "—"],
    ["GP", rp.gp ?? "—"],
    ["GS", rp.gs ?? "—"],
    ["MPG", rp.mpg ?? "—"],
    ["PTS", s.pts],
    ["FGM", s.fgm],
    ["FGA", s.fga],
    ["FG%", pct(player.stats.fgm, player.stats.fga)],
    ["3PM", s.threes],
    ["3PA", s.threepa],
    ["3P%", pct(player.stats.threes, player.stats.threepa)],
    ["FTM", s.ftm],
    ["FTA", s.fta],
    ["FT%", pct(player.stats.ftm, player.stats.fta)],
    ["ORB", s.orb],
    ["DRB", s.drb],
    ["TRB", s.reb],
    ["AST", s.ast],
    ["STL", s.stl],
    ["BLK", s.blk],
    ["TOV", s.tov],
    ["PF", s.pf],
  ];
}

function statsToggle(): string {
  return `
    <div class="segmented segmented-sm" role="group" aria-label="Stat mode">
      <button type="button" id="stats-pg-btn" class="seg ${state.statsMode === "pg" ? "is-active" : ""}" aria-pressed="${state.statsMode === "pg"}">Per Game</button>
      <button type="button" id="stats-p36-btn" class="seg ${state.statsMode === "p36" ? "is-active" : ""}" aria-pressed="${state.statsMode === "p36"}">Per 36</button>
    </div>
  `;
}

function statBio(player: Player): string {
  return `<p class="bio">${statRows(player).slice(1, 5).map(([k, v]) => `<span>${k} <b>${v}</b></span>`).join("")}</p>`;
}

function statTiles(player: Player): string {
  const rows = statRows(player);
  return `
    <div class="tiles">${rows.slice(5).map(([k, v]) => `<div class="tile"><span>${k}</span><b>${v}</b></div>`).join("")}</div>
  `;
}

function compareTable(mine: Player, theirs: Player, mineCost: string): string {
  const head: [string, string, string][] = [["Cost", mineCost, `<span class="cost-now">$${theirs.cost}</span>`]];
  if (state.difficulty === "casual") head.push(["OVR", `<span class="ovr">${mine.normalizedRating}</span>`, `<span class="ovr">${theirs.normalizedRating}</span>`]);
  const a = statRows(mine);
  const b = statRows(theirs);
  return `
    <table class="compare">
      <thead><tr><th scope="col"><span class="sr-only">Stat</span></th><th scope="col" class="c-team">Your Team${pname(mine.fullName, "c-name")}</th><th scope="col" class="c-fa">Free Agent${pname(theirs.fullName, "c-name")}</th></tr></thead>
      <tbody>
        ${head.map(([k, x, y]) => `<tr class="c-id"><th scope="row">${k}</th><td>${x}</td><td>${y}</td></tr>`).join("")}
        ${a.map(([k, v], i) => `<tr${i === 5 ? ` class="sep"` : ""}><th scope="row">${k}</th><td>${v}</td><td>${b[i][1]}</td></tr>`).join("")}
      </tbody>
    </table>
  `;
}

function playerMeta(player: Player): string {
  return `${seasonLabel(player.seasonYear)} · ${teamAbbrForPlayer(player)} · ${player.positions.join("/")}`;
}

function miniCard(player: Player, label: "Your Team" | "Free Agent", costHtml: string): string {
  return `
    <div class="mini mini-${label === "Your Team" ? "team" : "fa"}">
      <span class="badge badge-${label === "Your Team" ? "team" : "fa"}">${label}</span>
      <b class="mini-name">${esc(player.fullName)}</b>
      <span class="mini-meta">${playerMeta(player)}</span>
      <span class="mini-foot"><span class="mini-cost">${costHtml}</span>${state.difficulty === "casual" ? `<span class="ovr">${player.normalizedRating} OVR</span>` : ""}</span>
    </div>
  `;
}

function detailShell(o: { key: string; open: boolean; label: string; head: string; body: string; foot?: string }): string {
  return `
    <aside class="detail${o.open ? " is-open" + entering("detail:" + o.key) : " is-idle"}" aria-label="${esc(o.label)}">
      ${o.open ? `<div class="sheet-grabber" aria-hidden="true"></div>` : ""}
      <header class="detail-head">
        ${o.head}
        ${o.open ? `<button type="button" id="detail-close" class="icon-btn" aria-label="Close details">${icons.close()}</button>` : ""}
      </header>
      <div class="detail-body" data-scroll-key="detail-${esc(o.key)}">${o.body}</div>
      ${o.foot ? `<footer class="detail-foot">${o.foot}</footer>` : ""}
    </aside>
  `;
}

function renderDetail(): { html: string; open: boolean } {
  const isElite = state.difficulty === "elite";
  const selected = state.viewMode === "draft" && state.selectedPlayerId
    ? state.draftPool.find((p) => p.id === state.selectedPlayerId) ?? null
    : null;

  if (selected) {
    const primary = selected.positions[0] as Position;
    const occupant = state.pendingPicks.find((pk) => pk.slot === primary)?.player ?? state.userRoster[primary] ?? null;
    const comparing = !!occupant && occupant.id !== selected.id;
    const assigned = state.pendingPicks.find((pk) => pk.player.id === selected.id);
    const canAssign = state.draftMode !== "complete";
    const occInfo = comparing ? slotInfo(primary) : null;
    const head = `
      <div class="detail-title">
        <span class="badge badge-fa">Free Agent</span>
        <h3>${esc(selected.fullName)}</h3>
        <p class="detail-meta">${playerMeta(selected)} · <b class="cost-now">$${selected.cost}</b>${state.difficulty === "casual" ? ` · <span class="ovr">${selected.normalizedRating} OVR</span>` : ""}</p>
      </div>
    `;
    const body = `
      ${comparing ? `<div class="mini-pair">${miniCard(occupant!, "Your Team", slotCostHtml(occupant!, occInfo!.discount))}${miniCard(selected, "Free Agent", `<span class="cost-now">$${selected.cost}</span>`)}</div>` : ""}
      ${isElite
        ? `<p class="muted-note">Elite difficulty: stats are hidden.</p>`
        : `<div class="detail-toolbar"><span class="detail-toolbar-label">${comparing ? `Compare at ${primary}` : "Season stats"}</span>${statsToggle()}${comparing ? "" : statBio(selected)}</div>
           ${comparing ? compareTable(occupant!, selected, slotCostHtml(occupant!, occInfo!.discount)) : statTiles(selected)}`}
    `;
    const slots = selected.positions.filter((slot) => canAssign);
    const ordered = [primary, ...slots.filter((s) => s !== primary)].filter((s) => selected.positions.includes(s));
    const after = costIfAssigned(selected, primary);
    const over = after > state.budget;
    const foot = canAssign ? `
      <p class="budget-after${over ? " is-over" : ""}">Budget after signing at ${primary}: <b>$${after} / $${state.budget}</b>${over ? " · over budget" : ""}</p>
      <div class="assign-row">
        ${ordered.map((slot, i) => {
          const here = assigned?.slot === slot;
          return `<button type="button" class="btn ${i === 0 ? "btn-primary btn-lg assign-main" : "btn-secondary btn-lg"}" data-replace-slot="${slot}"${here ? ` disabled aria-disabled="true"` : ""}>${here ? `${icons.check(18)} Signed at ${slot}` : i === 0 ? `Assign to ${slot}` : slot}</button>`;
        }).join("")}
      </div>
    ` : "";
    return { html: detailShell({ key: selected.id, open: true, label: "Free agent details", head, body, foot }), open: true };
  }

  const slot = state.selectedRosterSlot;
  const info = slot ? slotInfo(slot) : null;
  if (slot && info && info.player) {
    const player = info.player;
    const head = `
      <div class="detail-title">
        <span class="badge badge-team">Your Team · ${slot}</span>
        <h3>${esc(player.fullName)}</h3>
        <p class="detail-meta">${playerMeta(player)} · <b>${slotCostHtml(player, info.discount)}</b>${state.difficulty === "casual" ? ` · <span class="ovr">${player.normalizedRating} OVR</span>` : ""}</p>
      </div>
    `;
    const notes: string[] = [];
    if (info.pick && info.willReset) notes.push(`New signing. <b>Reset</b> brings back ${esc(state.userRoster[slot]!.fullName)}.`);
    else if (info.pick) notes.push("New signing — locked in when the season starts.");
    if (state.agedUpSlots.has(slot)) notes.push("Aged up this offseason.");
    if (info.canAgeUp) notes.push("<b>Age Up</b> advances this player to a later real season at his locked cost. Once per offseason, permanent, and you won't see the new stats first.");
    const body = `
      ${notes.length ? `<div class="notes">${notes.map((n) => `<p>${n}</p>`).join("")}</div>` : ""}
      ${isElite
        ? `<p class="muted-note">Elite difficulty: stats are hidden.</p>`
        : `<div class="detail-toolbar"><span class="detail-toolbar-label">Season stats</span>${statsToggle()}${statBio(player)}</div>${statTiles(player)}`}
    `;
    const actions: string[] = [];
    if (info.pick && info.showDiscountToggle) actions.push(`<button type="button" class="btn btn-secondary btn-lg" data-toggle-discount="${slot}">${icons.tag(18)} ${info.discount > 0 ? "Remove Discount" : "Apply Discount"}</button>`);
    if (info.pick) actions.push(`<button type="button" class="btn btn-secondary btn-lg" data-clear-slot="${slot}">${info.willReset ? `${icons.undo(18)} Reset` : `${icons.trash(18)} Clear`}</button>`);
    if (info.canAgeUp) actions.push(`<button type="button" class="btn btn-secondary btn-lg btn-age" data-age-up="${slot}">${icons.arrowUp(18)} Age Up</button>`);
    if (state.viewMode === "draft" && state.draftMode !== "complete") actions.push(`<button type="button" class="btn btn-ghost btn-lg" data-browse-pos="${slot}">Browse ${slot} free agents</button>`);
    const foot = actions.length ? `<div class="action-grid">${actions.join("")}</div>` : "";
    return { html: detailShell({ key: `slot-${slot}`, open: true, label: `${slot} details`, head, body, foot }), open: true };
  }

  // Idle panel (visible on desktop only)
  const last = state.seasonHistory[state.seasonHistory.length - 1];
  const idleBody = state.viewMode === "draft"
    ? `
      <div class="idle">
        <div class="idle-icon">${icons.arrowRight(28)}</div>
        <h3>Pick a free agent</h3>
        <p>Select any player in the grid to see his season stats and compare him with your current starter. Then assign him to a slot.</p>
        <ul class="idle-list">
          <li>Rows are cost ($5 to $1), columns are positions.</li>
          <li>Your roster must fit the budget: <b>$${effectiveRosterCost()} / $${state.budget}</b> used.</li>
          <li>Tap a roster slot for discounts, reset and Age Up.</li>
          <li>${draftRuleText()}</li>
        </ul>
      </div>`
    : `
      <div class="idle">
        ${last ? `
          <span class="badge badge-team">Last season · ${last.leagueName}</span>
          <div class="idle-record">${last.wins}–${last.losses}</div>
          <p class="idle-rank">${ordinal(last.rank)} of ${last.totalTeams} · <span class="outcome-text outcome-${last.outcome}">${OUTCOME_TEXT[last.outcome]}</span></p>
        ` : `<h3>Season in progress</h3>`}
        <p>Tap any team in the standings to open its season box score.</p>
      </div>`;
  return {
    html: detailShell({ key: "idle", open: false, label: "Details", head: `<div class="detail-title"><h3>${state.viewMode === "draft" ? "Player details" : "Season"}</h3></div>`, body: idleBody }),
    open: false,
  };
}

const OUTCOME_TEXT: Record<SeasonRecord["outcome"], string> = {
  promoted: "Promoted",
  demoted: "Demoted",
  stayed: "Stayed",
  champion: "Champion",
};

// ---------------------------------------------------------------------------
// Action bar (always visible): key status + the primary action
// ---------------------------------------------------------------------------

function renderActionBar(): string {
  const cost = effectiveRosterCost();
  const over = cost > state.budget;
  const usedDisc = state.pendingPicks.reduce((t, p) => t + p.discount, 0);
  const userRank = rankForTeam("user");
  const chips: string[] = [];
  chips.push(`<span class="chip chip-budget${over ? " is-over" : ""}" title="Roster cost / budget"><span class="chip-k">Budget</span><b>$${cost}/$${state.budget}</b>${over ? `<span class="chip-warn">Over</span>` : ""}</span>`);
  if (state.viewMode === "draft" && state.draftMode === "initial") {
    const filled = POSITIONS.filter((slot) => projectedRoster()[slot]).length;
    chips.push(`<span class="chip${filled === 5 ? " is-ok" : ""}"><span class="chip-k">Picks</span><b>${filled}/5</b></span>`);
  }
  if (state.discountPoints > 0) chips.push(`<span class="chip chip-disc" title="Discounts available / earned"><span class="chip-k">Discounts</span><b>${state.discountPoints - usedDisc}/${state.discountPoints}</b></span>`);
  if (userRank || state.lastRecord) {
    const parts: string[] = [];
    if (userRank) parts.push(`<span class="chip-k">Rank</span><b>${userRank}/${LEAGUES[state.leagueIndex].teams}</b>`);
    if (state.lastRecord) parts.push(`<b>${state.lastRecord.wins}–${state.lastRecord.losses}</b>`);
    chips.push(`<span class="chip" title="Rank and record">${parts.join(`<span class="chip-dot">·</span>`)}</span>`);
  }

  let primary = "";
  if (state.viewMode === "draft") {
    const ok = canSubmitDraft();
    let why = "";
    if (!ok) {
      const filled = POSITIONS.filter((slot) => projectedRoster()[slot]).length;
      if (state.draftMode === "initial" && state.pendingPicks.length !== 5) why = `Sign ${5 - state.pendingPicks.length} more`;
      else if (filled < 5) why = "Fill every slot";
      else if (over) why = `$${cost - state.budget} over budget`;
    }
    primary = `<button type="button" id="submit-draft" class="btn btn-primary btn-xl" ${ok ? "" : "disabled"}><span class="btn-label">Start Season</span>${ok ? icons.arrowRight(20) : `<span class="btn-why">${why}</span>`}</button>`;
  } else if (state.isSimulating) {
    const p = ui.simTotal > 0 ? Math.round((ui.simPlayed / ui.simTotal) * 100) : 0;
    primary = `<div class="sim-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="Simulating season"><span class="sim-label">Simulating… ${ui.simPlayed}/${ui.simTotal || "—"}</span><span class="sim-track"><i style="width:${p}%"></i></span></div>`;
  } else if (state.completed) {
    primary = state.championOverlayDismissed
      ? `<button type="button" id="champ-reopen" class="btn btn-primary btn-xl">${icons.trophy(20)}<span class="btn-label">Championship Summary</span></button>`
      : `<button type="button" class="btn btn-primary btn-xl" disabled><span class="btn-label">Champion!</span></button>`;
  } else if (!state.pendingResult) {
    primary = `<button type="button" id="next-season" class="btn btn-primary btn-xl"><span class="btn-label">Free Agency</span>${icons.arrowRight(20)}</button>`;
  } else {
    primary = `<button type="button" class="btn btn-primary btn-xl" disabled><span class="btn-label">Season complete</span></button>`;
  }

  return `
    <footer class="actionbar">
      <div class="actionbar-inner">
        <div class="chips">${chips.join("")}</div>
        <div class="primary">${primary}</div>
      </div>
    </footer>
  `;
}

// ---------------------------------------------------------------------------
// Modals
// ---------------------------------------------------------------------------

function modal(o: { key: string; backdropId?: string; size?: "sm" | "md" | "lg"; cls?: string; titleId: string; head: string; body: string; foot?: string }): string {
  return `
    <div class="modal-backdrop modal-${o.size ?? "md"} ${o.cls ?? ""}${entering(o.key)}"${o.backdropId ? ` id="${o.backdropId}"` : ""}>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="${o.titleId}">
        <header class="modal-head">${o.head}</header>
        <div class="modal-body" data-scroll-key="modal-${o.key}">${o.body}</div>
        ${o.foot ? `<footer class="modal-foot">${o.foot}</footer>` : ""}
      </div>
    </div>
  `;
}

function renderSettings(): string {
  const head = `
    <div class="modal-title"><h2 id="settings-title">Settings</h2><p class="modal-sub">Season ${state.seasonYear} · ${LEAGUES[state.leagueIndex].name}</p></div>
    <button type="button" id="settings-close" class="icon-btn" aria-label="Close settings">${icons.close()}</button>
  `;
  const body = `
    <section class="set-group">
      <h3>Difficulty</h3>
      <div class="segmented" role="group" aria-label="Difficulty">
        ${(["casual", "competitive", "elite"] as Difficulty[]).map((d) => `<button type="button" class="seg ${state.difficulty === d ? "is-active" : ""}" data-diff="${d}" aria-pressed="${state.difficulty === d}" title="${DIFF_INFO[d].desc}">${DIFF_INFO[d].name}</button>`).join("")}
      </div>
      <p class="set-hint">${DIFF_INFO[state.difficulty].desc}</p>
    </section>
    <section class="set-group">
      <h3><label for="multiplier">Handicap</label></h3>
      <input id="multiplier" class="input" type="number" inputmode="decimal" value="${state.multiplier}" step="1" min="0" />
      <p class="set-hint">Bonus points added to your score each game (win/loss only). Your highest handicap is shown when you win.</p>
    </section>
    <section class="set-group">
      <h3>Seed</h3>
      <div class="seed-box"><span>Current seed</span><code>${esc(state.seed)}</code></div>
      <div class="btn-pair">
        <a id="restart-same" class="btn btn-secondary btn-lg" href="?seed=${encodeURIComponent(state.seed)}">${icons.refresh(18)} Restart Same</a>
        <a id="restart-new" class="btn btn-secondary btn-lg" href="${location.pathname}">${icons.shuffle(18)} New Seed</a>
      </div>
      <p class="set-hint">Restart Same replays this run; New Seed starts a fresh one.</p>
    </section>
  `;
  return modal({ key: "settings", backdropId: "settings-backdrop", size: "sm", cls: "modal-settings", titleId: "settings-title", head, body });
}

function renderHelpPanel(): string {
  const p = state.helpPage;
  const page1 = `
    <div class="help-page">
      <div class="help-section">
        <h3>🏆 Goal</h3>
        <p>Climb from the bottom league all the way up to the <strong>GOAT</strong> tier and win a championship there — in as few seasons as possible.</p>
      </div>
      <div class="help-section">
        <h3>🏅 Leagues &amp; Promotion</h3>
        <p>There are five leagues: <strong>G-League → NBA → All Star → Hall of Fame → GOAT</strong>. Each season you compete against <strong>real historical NBA teams</strong> drawn from the record books. Finish in the <strong>top 4</strong> to promote to the next league. Finish in the <strong>bottom 4</strong> and you'll be demoted. In the GOAT league there is no promotion — win the championship to complete the game.</p>
      </div>
      <div class="help-section">
        <h3>💰 Budget</h3>
        <p>Each player has a <strong>cost</strong>. Your roster must fit within your <strong>Budget</strong>. The budget increases as you rise through leagues. Going over budget means you can't start the season — you'll need to swap players.</p>
      </div>
      <div class="help-section">
        <h3>🧩 Free Agency (Picking Players)</h3>
        <p>Before each season, tap a player in the pool to see his stats, then assign him to one of your five roster positions (PG, SG, SF, PF, C). Once all five spots are filled within your budget, press <strong>Start Season</strong>.</p>
      </div>
      <div class="help-section">
        <h3>📈 Season Results</h3>
        <p>After each season you'll see your record, standing, and any <strong>Budget</strong> or <strong>Discount</strong> rewards earned.</p>
      </div>
    </div>
  `;
  const page2 = `
    <div class="help-page">
      <div class="help-section">
        <h3>⬆️ Age Up</h3>
        <p>Once per offseason, you can <strong>Age Up</strong> a player — advancing them to a later point in their real career. Their cost is locked to whatever it was when you first signed them, so you can end up with a player performing well above their price. The catch: you won't see their updated stats before committing, and there's no guarantee they improve. Careers peak and fade — age someone past their prime and they may come back worse. It's a permanent decision, so use it wisely if you don't know their history. Tap a roster slot to find it.</p>
      </div>
      <div class="help-section">
        <h3>🏷️ Discounts</h3>
        <p>Discounts let you reduce a player's cost by 1 when you sign them during free agency. You earn discounts by finishing <strong>1st or 2nd in any league</strong> at the end of a season. You can apply at most one discount per pick, and once applied the reduced cost is locked in permanently for that player. Unused discounts disappear when the season starts. Tap a newly signed player's slot to apply one.</p>
      </div>
      <div class="help-section">
        <h3>🎯 Handicap</h3>
        <p>The <strong>Handicap</strong> (in Settings) adds bonus points to your team's score after each simulated game — for win/loss purposes only. It doesn't affect your stats. Use it if you want an easier experience. Your highest handicap used is tracked and shown when you win.</p>
      </div>
      <div class="help-section">
        <h3>🎚️ Difficulty</h3>
        <p><strong>Casual</strong> shows stats and OVR ratings, <strong>Competitive</strong> hides OVR, and <strong>Elite</strong> hides everything. You can change it in Settings at any time; your lowest difficulty used is shown when you win.</p>
      </div>
      <div class="help-section">
        <h3>🔁 Seed</h3>
        <p>Every game run uses a <strong>seed</strong> — a code that determines which players appear and how opposing rosters are built. Use <strong>Restart Same</strong> in Settings to replay the exact same run, or <strong>New Seed</strong> for a fresh random game.</p>
      </div>
    </div>
  `;
  const page3 = `
    <div class="help-page">
      <div class="help-section">
        <h3>🎲 Simulation</h3>
        <p>Each game runs possession-by-possession — <strong>75 possessions per side</strong> — across a full round-robin schedule. Every visible stat feeds into the engine in some way: FGA drives a player's shot volume, assists raise field goal percentage on those attempts, offensive rebounds generate extra possessions, turnovers give them away for free, and much more. Build a balanced roster and the numbers add up.</p>
      </div>
      <div class="help-section">
        <h3>⭐ OVR Rating</h3>
        <p>Player ratings are derived from <strong>John Hollinger's Game Score formula</strong>, scaled to a <strong>55–99</strong> range across all player seasons in the database. This gives a single number that reflects a player's overall contribution relative to the full historical pool.</p>
      </div>
      <div class="help-section">
        <h3>📅 Player Pool</h3>
        <p>All players and opposing teams are drawn from <strong>NBA seasons from 1979 onward</strong> — the year the three-point line was introduced. This ensures every team in the database played under the same fundamental rules.</p>
      </div>
      <div class="help-section">
        <h3>🗂️ League Assignment</h3>
        <p>Teams are not randomly distributed across leagues. Every team-season in the database is ranked by historical win percentage and split into five tiers from worst to best. Each season, a random sample of teams is drawn from that tier's pool:</p>
        ${(() => {
          const ranges = getTierWinPctRanges();
          const rows = LEAGUES.map((l, i) => {
            const r = ranges.get(i);
            const winRange = r ? `${(r.min * 100).toFixed(1)}% – ${(r.max * 100).toFixed(1)}%` : "—";
            return `<tr><td>${l.name}</td><td>${l.teams} of ~252</td><td>${winRange}</td></tr>`;
          }).join("");
          return `<div class="table-scroll"><table class="help-table">
            <thead><tr><th>League</th><th>Sampled / Pool</th><th>Win %</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>`;
        })()}
      </div>
    </div>
  `;
  const titles = ["How to Play", "Specifics", "Under the Hood"];
  const head = `
    <div class="modal-title"><h2 id="help-title">${titles[p - 1]}</h2><p class="modal-sub">Ball Knowledge — Help</p></div>
    <button type="button" class="icon-btn" id="help-close" aria-label="Close help">${icons.close()}</button>
    <div class="segmented help-tabs" role="tablist" aria-label="Help pages">
      <button type="button" role="tab" class="seg ${p === 1 ? "is-active" : ""}" id="help-page-1" aria-selected="${p === 1}">Basics</button>
      <button type="button" role="tab" class="seg ${p === 2 ? "is-active" : ""}" id="help-page-2" aria-selected="${p === 2}">Specifics</button>
      <button type="button" role="tab" class="seg ${p === 3 ? "is-active" : ""}" id="help-page-3" aria-selected="${p === 3}">Details</button>
    </div>
  `;
  const foot = `
    ${p < 3 ? `<button type="button" class="btn btn-secondary btn-lg" data-help-next="${p + 1}">Next ${icons.arrowRight(18)}</button>` : ""}
    <button type="button" class="btn btn-primary btn-lg" id="help-done">Got it</button>
  `;
  return modal({ key: "help", backdropId: "help-backdrop", size: "md", cls: "modal-help", titleId: "help-title", head, body: p === 1 ? page1 : p === 2 ? page2 : page3, foot });
}

function renderSeasonResultOverlay(record: SeasonRecord): string {
  const medal = record.rank === 1 ? "🥇" : record.rank === 2 ? "🥈" : "";
  const outcomeMap: Record<SeasonRecord["outcome"], string> = {
    promoted: "⬆ Promoted",
    demoted: "⬇ Demoted",
    stayed: "— Stayed",
    champion: "🏆 Champion",
  };
  const budgetGained = record.outcome === "promoted" ? 2 : record.outcome === "demoted" ? 0 : 1;
  const discountsGained = record.rank === 1 ? 2 : record.rank === 2 ? 1 : 0;
  const nextLeague = record.outcome === "promoted" ? LEAGUES[Math.min(LEAGUES.length - 1, record.leagueIndex + 1)].name
    : record.outcome === "demoted" ? LEAGUES[Math.max(0, record.leagueIndex - 1)].name : record.leagueName;
  const head = `
    <div class="modal-title result-title">
      <span class="badge badge-league">${record.leagueName}</span>
      <h2 id="result-title">Season ${record.year} complete</h2>
    </div>
  `;
  const body = `
    <div class="result">
      <div class="result-record">${record.wins}–${record.losses}</div>
      <div class="result-rank">${medal} ${ordinal(record.rank)} <span>of ${record.totalTeams}</span></div>
      <div class="result-outcome outcome-${record.outcome}">${outcomeMap[record.outcome]}</div>
      ${record.outcome !== "champion" ? `<p class="result-next">Next season: <b>${nextLeague}</b></p>` : ""}
      <div class="result-rewards">
        <div class="reward"><span>Budget</span><b>+${budgetGained}</b></div>
        <div class="reward"><span>Discounts</span><b>+${discountsGained}</b></div>
      </div>
    </div>
  `;
  const foot = `<button type="button" class="btn btn-primary btn-lg btn-block" id="close-result">See Standings</button>`;
  return `<div id="season-result-overlay" class="overlay-anchor">${modal({ key: `result-${record.year}`, size: "sm", cls: "modal-result", titleId: "result-title", head, body, foot })}</div>`;
}

function renderTeamPopup(teamId: string): string {
  const team = state.teams.find((t) => t.id === teamId);
  if (!team) return "";
  const standing = state.standings.find((s) => s.teamId === teamId);
  const lines = state.seasonBoxStats?.get(teamId) ?? [];

  const pctS = (m: number, a: number) => a > 0 ? (m / a * 100).toFixed(1) + "%" : "—";
  const pg = (v: number, gp: number) => gp > 0 ? (v / gp).toFixed(1) : "0.0";
  const posOf = (playerId: string): Position | null => POSITIONS.find((p) => team.roster[p]?.id === playerId) ?? null;
  const posOrder: Record<string, number> = { PG: 0, SG: 1, SF: 2, PF: 3, C: 4 };

  const rows = lines
    .filter((l) => l.gp > 0)
    .sort((a, b) => (posOrder[posOf(a.playerId) ?? "C"] ?? 9) - (posOrder[posOf(b.playerId) ?? "C"] ?? 9))
    .map((l) => `
      <tr>
        <th scope="row" class="sticky-col"><span class="pos-tag">${posOf(l.playerId) ?? "—"}</span>${pname(l.fullName, "pop-name", 1)}</th>
        <td>${l.gp}</td>
        <td class="pop-pts">${pg(l.pts, l.gp)}</td>
        <td>${pg(l.fgm, l.gp)}-${pg(l.fga, l.gp)}</td>
        <td class="pop-dim">${pctS(l.fgm, l.fga)}</td>
        <td>${pg(l.fgm3, l.gp)}-${pg(l.fga3, l.gp)}</td>
        <td class="pop-dim">${pctS(l.fgm3, l.fga3)}</td>
        <td>${pg(l.ftm, l.gp)}-${pg(l.fta, l.gp)}</td>
        <td class="pop-dim">${pctS(l.ftm, l.fta)}</td>
        <td>${pg(l.orb + l.drb, l.gp)}</td>
        <td>${pg(l.ast, l.gp)}</td>
        <td>${pg(l.stl, l.gp)}</td>
        <td>${pg(l.blk, l.gp)}</td>
        <td class="pop-tov">${pg(l.tov, l.gp)}</td>
      </tr>
    `).join("");

  const totGP = Math.max(...lines.map((l) => l.gp), 1);
  const tot = lines.reduce((acc, l) => ({
    pts: acc.pts + l.pts, fgm: acc.fgm + l.fgm, fga: acc.fga + l.fga,
    fgm3: acc.fgm3 + l.fgm3, fga3: acc.fga3 + l.fga3,
    ftm: acc.ftm + l.ftm, fta: acc.fta + l.fta,
    orb: acc.orb + l.orb, drb: acc.drb + l.drb,
    ast: acc.ast + l.ast, stl: acc.stl + l.stl, blk: acc.blk + l.blk, tov: acc.tov + l.tov, pf: acc.pf + l.pf,
  }), { pts: 0, fgm: 0, fga: 0, fgm3: 0, fga3: 0, ftm: 0, fta: 0, orb: 0, drb: 0, ast: 0, stl: 0, blk: 0, tov: 0, pf: 0 });

  const totRow = `
    <tr class="pop-totals">
      <th scope="row" class="sticky-col">Team / G</th>
      <td>${totGP}</td>
      <td class="pop-pts">${pg(tot.pts, totGP)}</td>
      <td>${pg(tot.fgm, totGP)}-${pg(tot.fga, totGP)}</td>
      <td class="pop-dim">${pctS(tot.fgm, tot.fga)}</td>
      <td>${pg(tot.fgm3, totGP)}-${pg(tot.fga3, totGP)}</td>
      <td class="pop-dim">${pctS(tot.fgm3, tot.fga3)}</td>
      <td>${pg(tot.ftm, totGP)}-${pg(tot.fta, totGP)}</td>
      <td class="pop-dim">${pctS(tot.ftm, tot.fta)}</td>
      <td>${pg(tot.orb + tot.drb, totGP)}</td>
      <td>${pg(tot.ast, totGP)}</td>
      <td>${pg(tot.stl, totGP)}</td>
      <td>${pg(tot.blk, totGP)}</td>
      <td class="pop-tov">${pg(tot.tov, totGP)}</td>
    </tr>
  `;

  const real = getRealTeamRecord(team.id);
  const rank = rankForTeam(teamId);
  const head = `
    <div class="modal-title">
      <h2 id="team-title">${esc(team.name)}</h2>
      <p class="modal-sub">
        ${standing ? `${rank ? `${ordinal(rank)} · ` : ""}<b>${standing.wins}–${standing.losses}</b> · ${avg(standing.pointsFor, standing)} PPG · ${avg(standing.pointsAgainst, standing)} OPP` : ""}
        ${real ? `<span class="orig-record">Original record ${real.wins}–${real.losses}</span>` : ""}
      </p>
    </div>
    <button type="button" class="icon-btn" id="close-team-popup" aria-label="Close box score">${icons.close()}</button>
  `;
  const body = `
    <p class="table-hint">Season per-game averages. Swipe the table sideways for more.</p>
    <div class="table-scroll" data-scroll-key="team-table-${esc(teamId)}">
      <table class="box">
        <thead>
          <tr>
            <th scope="col" class="sticky-col">Player</th><th>GP</th><th>PTS</th>
            <th>FG</th><th>FG%</th><th>3PT</th><th>3P%</th><th>FT</th><th>FT%</th>
            <th>REB</th><th>AST</th><th>STL</th><th>BLK</th><th>TOV</th>
          </tr>
        </thead>
        <tbody>${rows}${totRow}</tbody>
      </table>
    </div>
  `;
  return modal({ key: `team-${teamId}`, backdropId: "team-popup-backdrop", size: "lg", cls: "modal-team", titleId: "team-title", head, body });
}

function renderChampionshipOverlay(): string {
  const totalWins = state.seasonHistory.reduce((t, r) => t + r.wins, 0);
  const totalLosses = state.seasonHistory.reduce((t, r) => t + r.losses, 0);
  const goldCount = state.seasonHistory.filter((r) => r.rank === 1 && r.outcome !== "champion").length;
  const silverCount = state.seasonHistory.filter((r) => r.rank === 2).length;
  const finalRoster = state.seasonHistory[state.seasonHistory.length - 1]?.roster ?? state.userRoster;
  const outcomeMap: Record<SeasonRecord["outcome"], string> = {
    promoted: "⬆ Promoted",
    demoted: "⬇ Demoted",
    stayed: "— Stayed",
    champion: "🏆 Champion",
  };
  const stats: string[] = [
    `<div class="cstat"><b>${totalWins}–${totalLosses}</b><span>All-Time Record</span></div>`,
    `<div class="cstat"><b>${state.seasonHistory.length}</b><span>Seasons</span></div>`,
  ];
  if (state.timerFinalMs != null) stats.push(`<div class="cstat"><b>${formatTimer(state.timerFinalMs)}</b><span>Time</span></div>`);
  if (state.timerFinalMs != null && state.timerPausedMs >= 1000) stats.push(`<div class="cstat is-dim"><b>${formatTimer(state.timerPausedMs)}</b><span>Paused</span></div>`);
  if (goldCount > 0) stats.push(`<div class="cstat"><b>🥇 ×${goldCount}</b><span>Gold Seasons</span></div>`);
  if (silverCount > 0) stats.push(`<div class="cstat"><b>🥈 ×${silverCount}</b><span>Silver Seasons</span></div>`);
  if (state.maxHandicap > 0) stats.push(`<div class="cstat"><b>+${state.maxHandicap}</b><span>Max Handicap</span></div>`);
  stats.push(`<div class="cstat"><b>${state.lowestDifficulty.charAt(0).toUpperCase() + state.lowestDifficulty.slice(1)}</b><span>Difficulty</span></div>`);

  const head = `
    <div class="champ-head">
      <div class="champ-trophy" aria-hidden="true">🏆</div>
      <div><h2 id="champ-title">Champion</h2><p class="modal-sub">GOAT status achieved in ${state.seasonHistory.length} season${state.seasonHistory.length !== 1 ? "s" : ""}</p></div>
    </div>
  `;
  const body = `
    <div class="cstats">${stats.join("")}</div>
    <section class="csection">
      <div class="csection-head">
        <h3>Season Timeline</h3>
        <button type="button" class="btn btn-ghost btn-sm" id="tl-roster-toggle" data-open="${ui.tlRosters ? "1" : "0"}" aria-expanded="${ui.tlRosters}">${ui.tlRosters ? "Hide Rosters ▴" : "Show Rosters ▾"}</button>
      </div>
      <ol class="timeline" id="champion-timeline">
        ${state.seasonHistory.map((r, idx) => {
          const prev = idx > 0 ? state.seasonHistory[idx - 1] : null;
          const medal = r.rank === 1 && r.outcome !== "champion" ? "🥇" : r.rank === 2 ? "🥈" : "";
          return `
            <li class="tl-item outcome-${r.outcome}">
              <div class="tl-row">
                <span class="tl-season">S${r.year}</span>
                <span class="tl-league">${r.leagueName}</span>
                <span class="tl-record">${r.wins}–${r.losses}</span>
                <span class="tl-rank">${medal}${r.rank}/${r.totalTeams}</span>
                <span class="tl-outcome">${outcomeMap[r.outcome]}</span>
              </div>
              ${ui.tlRosters ? `<div class="tl-roster tl-roster-row">${POSITIONS.map((slot) => {
                const p = r.roster[slot];
                if (!p) return "";
                const rp = p as unknown as RealPlayer;
                const age = rp.age != null ? ` (${rp.age})` : "";
                const changed = prev && prev.roster[slot]?.id !== p.id;
                const agedUp = changed && r.agedUpSlots.includes(slot);
                const cls = agedUp ? " is-aged" : changed ? " is-changed" : "";
                return `<span class="tl-player${cls}"><b>${slot}</b> ${seasonLabel(p.seasonYear)} ${esc(p.fullName)}${age} · ${p.normalizedRating} OVR</span>`;
              }).filter(Boolean).join("")}</div>` : ""}
            </li>
          `;
        }).join("")}
      </ol>
      ${ui.tlRosters ? `<p class="tl-legend"><span class="is-changed">New signing</span><span class="is-aged">Aged up</span></p>` : ""}
    </section>
    <section class="csection">
      <h3>Championship Roster</h3>
      <div class="croster">
        ${POSITIONS.map((slot) => {
          const player = finalRoster[slot];
          return `<div class="cslot"><span class="pos-tag">${slot}</span><span class="cslot-name">${player ? `<span class="cslot-season">${seasonLabel(player.seasonYear)}</span>${pname(player.fullName, "cslot-player")}` : "Empty"}</span><em>${player ? `${player.normalizedRating} OVR` : ""}</em></div>`;
        }).join("")}
      </div>
    </section>
  `;
  const foot = `
    <button type="button" class="btn btn-primary btn-lg champ-main" id="champ-close">View Standings</button>
    <a id="champ-restart-same" class="btn btn-secondary btn-lg" href="?seed=${encodeURIComponent(state.seed)}">${icons.refresh(18)} Same Seed</a>
    <a id="champ-restart-new" class="btn btn-secondary btn-lg" href="${location.pathname}">${icons.shuffle(18)} New Seed</a>
  `;
  return modal({ key: "champion", size: "lg", cls: "modal-champion", titleId: "champ-title", head, body, foot });
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function pauseTimerForHelp(): void {
  if (state.timerPauseStartWall == null) {
    state.timerPauseStartWall = Date.now();
  }
}

function closeHelp(): void {
  if (state.timerPauseStartWall != null) {
    state.timerPausedMs += Date.now() - state.timerPauseStartWall;
    state.timerPauseStartWall = null;
  }
  state.helpOpen = false;
  localStorage.setItem("helpSeen", "1");
  render();
}

/** UI-only: forget which player/slot sheet is open (no effect on game rules). */
function clearSelection(): void {
  state.selectedPlayerId = null;
  state.selectedRosterSlot = null;
  ui.focusPos = null;
}

/** Expose the action bar height so sheets/drawers stop above it and never hide the primary action. */
function syncActionBarHeight(): void {
  const bar = document.querySelector<HTMLElement>(".actionbar");
  document.documentElement.style.setProperty("--ab-h", `${bar ? bar.offsetHeight : 0}px`);
}

const DESKTOP_MQ = "(min-width: 1024px) and (min-height: 600px)";

/**
 * Make everything behind the topmost layer inert (not focusable, not clickable, hidden from assistive tech):
 * an open modal blocks the whole app; a phone/landscape detail sheet blocks the page behind it but keeps the
 * action bar (which stays visible above the sheet) usable. On desktop the detail panel is not modal.
 */
function applyInert(app: HTMLElement): void {
  const shell = app.querySelector<HTMLElement>(".app");
  if (!shell) return;
  const backdrops = shell.querySelectorAll<HTMLElement>(".modal-backdrop");
  const top = backdrops.length ? backdrops[backdrops.length - 1] : null;
  if (top) {
    Array.from(shell.children).forEach((child) => {
      if (!child.contains(top)) child.setAttribute("inert", "");
    });
    return;
  }
  const detail = shell.querySelector<HTMLElement>(".detail.is-open");
  if (detail && !window.matchMedia(DESKTOP_MQ).matches) {
    shell.querySelector(".topbar")?.setAttribute("inert", "");
    shell.querySelectorAll(".content-inner > *:not(.board), .board > *:not(.detail)").forEach((el) => el.setAttribute("inert", ""));
  }
}

let lastDesktop: boolean | null = null;
function onResize(): void {
  syncActionBarHeight();
  const appEl = document.querySelector<HTMLElement>("#app");
  if (appEl) fitNames(appEl);
  const desktop = window.matchMedia(DESKTOP_MQ).matches;
  if (lastDesktop !== null && desktop !== lastDesktop && state.difficultyChosen) render();
  lastDesktop = desktop;
}

function closeDetail(): void {
  state.selectedPlayerId = null;
  state.selectedRosterSlot = null;
  render();
}

function on(selector: string, handler: (el: HTMLElement, e: Event) => void): void {
  document.querySelectorAll<HTMLElement>(selector).forEach((el) => el.addEventListener("click", (e) => handler(el, e)));
}

function wireEvents(): void {
  // Help
  on("#help-btn", () => {
    pauseTimerForHelp();
    state.helpOpen = true;
    state.helpPage = 1;
    render();
  });
  on("#help-close", closeHelp);
  on("#help-done", closeHelp);
  on("#help-backdrop", (_el, e) => {
    if ((e.target as HTMLElement).id === "help-backdrop") closeHelp();
  });
  on("#help-page-1", () => { state.helpPage = 1; render(); });
  on("#help-page-2", () => { state.helpPage = 2; render(); });
  on("#help-page-3", () => { state.helpPage = 3; render(); });
  on("[data-help-next]", (el) => { state.helpPage = Number(el.dataset.helpNext) as 1 | 2 | 3; render(); });

  // Settings (pure UI)
  on("#settings-btn", () => { ui.settingsOpen = true; render(); });
  on("#settings-close", () => { ui.settingsOpen = false; render(); });
  on("#settings-backdrop", (_el, e) => {
    if (e.target === e.currentTarget) { ui.settingsOpen = false; render(); }
  });

  // Stats mode
  on("#stats-pg-btn", () => { state.statsMode = "pg"; render(); });
  on("#stats-p36-btn", () => { state.statsMode = "p36"; render(); });

  // Pool selection
  on("[data-select-player]", (el) => {
    const id = el.dataset.selectPlayer!;
    state.selectedPlayerId = state.selectedPlayerId === id ? null : id;
    state.selectedRosterSlot = null;  // clear roster selection when picking from pool
    render();
  });

  // Roster slots
  on("[data-slot-click]", (el) => {
    const slot = el.dataset.slotClick as Position;
    const pick = state.pendingPicks.find((item) => item.slot === slot);
    const existingPlayer = pick?.player ?? state.userRoster[slot];
    const selectedPlayer = state.viewMode === "draft" && state.selectedPlayerId ? state.draftPool.find((p) => p.id === state.selectedPlayerId) : null;
    if (!existingPlayer) {
      // Empty slot: highlight that position's column in the pool (pure UI)
      if (state.viewMode === "draft" && !selectedPlayer) {
        ui.focusPos = ui.focusPos === slot ? null : slot;
        render();
        document.querySelector(".pool")?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      }
    } else {
      // Occupied slot: toggle stat view
      const alreadySelected = state.selectedRosterSlot === slot;
      state.selectedRosterSlot = alreadySelected ? null : slot;
      state.selectedPlayerId = null;
      render();
    }
  });
  on("[data-browse-pos]", (el) => {
    ui.focusPos = el.dataset.browsePos as Position;
    state.selectedRosterSlot = null;
    render();
    document.querySelector(".pool")?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  });
  on("[data-replace-slot]", (el) => {
    const slot = el.dataset.replaceSlot as Position;
    const selectedPlayer = state.selectedPlayerId ? state.draftPool.find((p) => p.id === state.selectedPlayerId) : null;
    if (selectedPlayer && selectedPlayer.positions.includes(slot) && state.draftMode !== "complete") {
      state.selectedPlayerId = null;
      state.selectedRosterSlot = null;
      ui.focusPos = null;
      draftPlayer(selectedPlayer.id, slot);
    }
  });
  on("[data-age-up]", (el) => {
    const slot = el.dataset.ageUp as Position;
    const rosterPlayer = state.userRoster[slot] as unknown as RealPlayer;
    if (!rosterPlayer || state.agedUpSlots.has(slot)) return;
    const next = getNextSeasonPlayer(rosterPlayer, rosterPlayer.cost);
    if (!next) return;
    state.userRoster[slot] = next as unknown as Player;
    state.agedUpSlots.add(slot);
    state.selectedRosterSlot = slot;
    render();
  });
  on("[data-clear-slot]", (el) => {
    state.pendingPicks = state.pendingPicks.filter((pick) => pick.slot !== el.dataset.clearSlot);
    state.selectedPlayerId = null;
    render();
  });
  on("[data-toggle-discount]", (el) => toggleDiscount(el.dataset.toggleDiscount as Position));
  on("#detail-close", closeDetail);
  on("#detail-backdrop", closeDetail);

  // Primary actions
  on("#submit-draft", () => {
    if (canSubmitDraft()) clearSelection(); // close any sheet before the season starts
    submitDraft();
  });
  on("#next-season", () => {
    clearSelection();
    if (state.pendingLeagueChange) { updateCpuRosters(); state.pendingLeagueChange = false; }
    state.viewMode = "draft";
    render();
  });

  // Settings controls
  const multInput = document.querySelector<HTMLInputElement>("#multiplier");
  multInput?.addEventListener("input", () => {
    const v = parseFloat(multInput.value);
    if (!isNaN(v) && v >= 0) state.multiplier = v;
  });
  on("[data-diff]", (el) => {
    const d = el.dataset.diff as "casual" | "competitive" | "elite";
    if (state.difficultyChosen) state.difficultyEverChanged = true;
    state.difficulty = d;
    if (difficultyRank(d) < difficultyRank(state.lowestDifficulty)) {
      state.lowestDifficulty = d;
    }
    localStorage.setItem("difficulty", d);
    render();
  });

  // Results / champion
  on("#close-result", () => {
    clearSelection();
    state.pendingResult = null;
    render();
  });
  on("#tl-roster-toggle", () => { ui.tlRosters = !ui.tlRosters; render(); });
  on("#champ-close", () => {
    state.championOverlayDismissed = true;
    render();
  });
  on("#champ-reopen", () => {
    state.championOverlayDismissed = false;
    render();
  });

  // Standings / team popup
  on("[data-team]", (el) => {
    const id = el.dataset.team!;
    // If standings view and we have box stats, open popup; always update selected
    if (state.viewMode === "standings" && state.seasonBoxStats) {
      state.teamPopupId = state.teamPopupId === id ? null : id;
    }
    state.selectedTeamId = id;
    render();
  });
  on("#close-team-popup", () => {
    state.teamPopupId = null;
    render();
  });
  on("#team-popup-backdrop", (_el, e) => {
    if (e.target === e.currentTarget) { state.teamPopupId = null; render(); }
  });
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Escape closes the topmost dismissible layer. */
function onKeydown(e: KeyboardEvent): void {
  if (e.key !== "Escape" || !state.difficultyChosen) return;
  if (state.helpOpen) { closeHelp(); return; }
  if (ui.settingsOpen) { ui.settingsOpen = false; render(); return; }
  if (state.teamPopupId) { state.teamPopupId = null; render(); return; }
  if (state.selectedPlayerId || state.selectedRosterSlot) { closeDetail(); }
}

// ===========================================================================
// Game logic (unchanged)
// ===========================================================================

function draftPlayer(playerId: string, slot: Position): void {
  const player = state.draftPool.find((item) => item.id === playerId);
  if (!player || !player.positions.includes(slot)) return;
  state.pendingPicks = state.pendingPicks.filter((pick) => pick.slot !== slot && pick.player.id !== player.id);
  state.pendingPicks.push({ slot, player, discount: 0 });
  render();
}

function toggleDiscount(slot: Position): void {
  state.pendingPicks = state.pendingPicks.map((pick) => {
    if (pick.slot !== slot) return pick;
    if (pick.discount > 0) return { ...pick, discount: 0 };
    const usedOther = state.pendingPicks.filter((p) => p.slot !== slot).reduce((t, p) => t + p.discount, 0);
    if (usedOther < state.discountPoints && pick.player.cost > 0) return { ...pick, discount: 1 };
    return pick;
  });
  render();
}

function canAddDiscount(slot: Position): boolean {
  const pick = state.pendingPicks.find((item) => item.slot === slot);
  if (!pick) return false;
  const used = state.pendingPicks.reduce((total, item) => total + item.discount, 0);
  return pick.discount < 1 && used < state.discountPoints && pick.player.cost - pick.discount > 0;
}

function canSubmitDraft(): boolean {
  if (state.isSimulating || state.completed || state.draftMode === "complete") return false;
  if (state.draftMode === "initial" && state.pendingPicks.length !== 5) return false;
  return effectiveRosterCost() <= state.budget && POSITIONS.every((slot) => projectedRoster()[slot]);
}

function submitDraft(): void {
  if (!canSubmitDraft()) return;
  // Burn any discounts permanently into each player's cost so they persist into future seasons.
  const committedRoster = projectedRoster();
  for (const pick of state.pendingPicks) {
    if (pick.discount > 0) {
      const p = committedRoster[pick.slot];
      if (p) committedRoster[pick.slot] = { ...p, cost: Math.max(0, p.cost - pick.discount) };
    }
  }
  state.userRoster = committedRoster;
  state.draftPool = state.draftPool.filter((player) => !state.pendingPicks.some((pick) => pick.player.id === player.id));
  if (state.draftMode === "initial") {
    createInitialTeams();
  } else {
    const userTeam = state.teams.find((team) => team.isUser);
    if (userTeam) userTeam.roster = state.userRoster;
  }
  state.pendingPicks = [];
  state.discountPoints = 0;
  state.draftMode = "complete";
  state.status = "Simulating season...";
  render();
  runSimulation();
}

function createInitialTeams(): void {
  const league = LEAGUES[state.leagueIndex];
  const cpuTeams = pickCpuTeams(state.leagueIndex, league.teams - 1, state.rng, state.draftPool);
  state.teams = [{ id: "user", name: "Your Team", isUser: true, roster: state.userRoster }, ...cpuTeams];
}

function autoRoster(pool: Player[], budget: number, rng: Rng): Roster {
  const attemptPool = [...pool];
  for (let attempt = 0; attempt < 700; attempt += 1) {
    const roster = buildUniqueRoster(attemptPool, budget, rng);
    if (!roster) continue;
    consumeRosterPlayers(pool, roster);
    return roster;
  }

  const fallback = buildFallbackRoster(attemptPool, budget);
  consumeRosterPlayers(pool, fallback);
  return fallback;
}

function buildUniqueRoster(pool: Player[], budget: number, rng: Rng): Roster | null {
  const available = rng.shuffle(pool);
  const roster = emptyRoster();
  let spent = 0;

  for (const slot of POSITIONS) {
    const candidates = available.filter((player) => player.positions.includes(slot));
    const affordable = candidates.filter((player) => spent + player.cost <= budget);
    const pick = affordable[0] ?? candidates[0];
    if (!pick) return null;
    roster[slot] = pick;
    spent += pick.cost;
    available.splice(available.findIndex((player) => player.id === pick.id), 1);
  }

  return spent <= budget ? roster : null;
}

function buildFallbackRoster(pool: Player[], budget: number): Roster {
  const available = [...pool];
  const roster = emptyRoster();
  let spent = 0;

  for (const slot of POSITIONS) {
    const candidates = available
      .filter((player) => player.positions.includes(slot))
      .sort((a, b) => a.cost - b.cost || b.normalizedRating - a.normalizedRating);
    const affordable = candidates.find((player) => spent + player.cost <= budget);
    const pick = affordable ?? candidates[0] ?? null;
    if (!pick) continue;
    roster[slot] = pick;
    spent += pick.cost;
    available.splice(available.findIndex((player) => player.id === pick.id), 1);
  }

  return roster;
}

function consumeRosterPlayers(pool: Player[], roster: Roster): void {
  for (const player of Object.values(roster)) {
    if (!player) continue;
    const index = pool.findIndex((candidate) => candidate.id === player.id);
    if (index >= 0) pool.splice(index, 1);
  }
}

async function runSimulation(): Promise<void> {
  if (state.draftMode !== "complete" || state.isSimulating) return;
  state.isSimulating = true;
  state.viewMode = "standings";
  state.status = "Simulating 82 games per team...";
  ui.simPlayed = 0; // UI-only progress bar
  ui.simTotal = 0;
  render();
  const { standings, boxStats } = await simulateSeasonPossession(
    state.teams,
    state.rng.fork(`season-${state.seasonYear}`),
    state.multiplier,
    (progress) => {
      state.standings = progress.standings;
      state.status = `Simulating ${progress.gamesPlayed}/${progress.totalGames} games...`;
      ui.simPlayed = progress.gamesPlayed; // UI-only progress bar
      ui.simTotal = progress.totalGames;
      render();
    }
  );
  state.standings = standings;
  state.seasonBoxStats = boxStats;
  finishSeason();
  render();
}

function finishSeason(): void {
  state.isSimulating = false;
  const rank = rankForTeam("user") ?? LEAGUES[state.leagueIndex].teams;
  const totalTeams = LEAGUES[state.leagueIndex].teams;
  const userStanding = state.standings.find((s) => s.teamId === "user");

  const isChampion = state.leagueIndex === LEAGUES.length - 1 && rank === 1;
  const isGoatTier = state.leagueIndex === LEAGUES.length - 1;
  const outcome: SeasonRecord["outcome"] = isChampion
    ? "champion"
    : rank <= 4 && !isGoatTier
    ? "promoted"
    : rank > totalTeams - 4 && state.leagueIndex > 0
    ? "demoted"
    : "stayed";

  const record: SeasonRecord = {
    year: state.seasonYear,
    leagueName: LEAGUES[state.leagueIndex].name,
    leagueIndex: state.leagueIndex,
    wins: userStanding?.wins ?? 0,
    losses: userStanding?.losses ?? 0,
    rank,
    totalTeams,
    outcome,
    roster: { ...state.userRoster },
    agedUpSlots: [...state.agedUpSlots],
  };
  state.seasonHistory.push(record);
  state.pendingResult = record;
  state.lastRecord = { wins: record.wins, losses: record.losses };
  if (state.multiplier > state.maxHandicap) state.maxHandicap = state.multiplier;

  if (isChampion) {
    state.completed = true;
    state.status = `GOAT status achieved in ${state.seasonYear} seasons.`;
    state.timerFinalMs = getTimerMs();
    return;
  }

  state.discountPoints = rank === 1 ? 2 : rank === 2 ? 1 : 0;
  // Budget: demoted=+0, stayed=+1, promoted=+2
  const promoted = outcome === "promoted";
  state.budget = Math.min(25, state.budget + (promoted ? 2 : outcome === "demoted" ? 0 : 1));
  const oldLeague = state.leagueIndex;
  if (promoted) state.leagueIndex = Math.min(LEAGUES.length - 1, state.leagueIndex + 1);
  else if (outcome === "demoted") state.leagueIndex = Math.max(0, state.leagueIndex - 1);
  const changedLeague = oldLeague !== state.leagueIndex;
  state.seasonYear += 1;
  state.draftMode = "freeAgency";
  state.agedUpSlots = new Set<Position>();
  state.pendingLeagueChange = changedLeague;
  // Fork the rng by season/league so each free agency draws from a fresh shuffle
  // of the full player pool — prevents the same players showing every season.
  state.draftPool = buildTierPool(state.leagueIndex, state.rng.fork(`fa-${state.leagueIndex}-${state.seasonYear}`), 999);
  state.pendingPicks = [];
  state.status = `${outcome === "promoted" ? "Promoted" : outcome === "demoted" ? "Demoted" : "Stayed put"} in ${LEAGUES[state.leagueIndex].name}. Sign new players or keep your roster.`;
  // updateCpuRosters is deferred to when the user actually enters free agency
  // so that standings team popups still work on the post-season screen.
}

function updateCpuRosters(): void {
  const league = LEAGUES[state.leagueIndex];
  const cpuTeams = pickCpuTeams(state.leagueIndex, league.teams - 1, state.rng, state.draftPool);
  state.teams = [{ id: "user", name: "Your Team", isUser: true, roster: state.userRoster }, ...cpuTeams];
  state.selectedTeamId = "user";
}

function projectedRoster(): Roster {
  const roster = { ...state.userRoster };
  for (const pick of state.pendingPicks) roster[pick.slot] = pick.player;
  return roster;
}

function effectiveRosterCost(): number {
  const roster = projectedRoster();
  const discountsByPlayer = new Map(state.pendingPicks.map((pick) => [pick.player.id, pick.discount]));
  return Object.values(roster).reduce((total, player) => {
    if (!player) return total;
    return total + Math.max(0, player.cost - (discountsByPlayer.get(player.id) ?? 0));
  }, 0);
}

function sortedPlayers(): Player[] {
  const direction = state.sortDirection === "asc" ? 1 : -1;
  return [...state.draftPool].sort((a, b) => {
    const av = valueForSort(a, state.sortKey);
    const bv = valueForSort(b, state.sortKey);
    if (typeof av === "string" || typeof bv === "string") return String(av).localeCompare(String(bv)) * direction;
    return (Number(av) - Number(bv)) * direction;
  });
}

function valueForSort(player: Player, key: SortKey): string | number {
  if (key === "positions") return player.positions.join("/");
  if (key in player.stats) return player.stats[key as keyof Player["stats"]];
  return player[key as keyof Player] as string | number;
}

function draftRuleText(): string {
  if (state.draftMode === "initial") return "Opening free agency: select exactly 5 players, one per slot. Costs must fit the budget.";
  if (state.draftMode === "freeAgency") return "Free agency: keep your roster or swap any players. Max 1 discount per pick; unused discounts disappear.";
  return "Season roster is locked.";
}

// ---------------------------------------------------------------------------
// Helpers for display
// ---------------------------------------------------------------------------

/** Return stats scaled to per-36 minutes if statsMode is p36, otherwise per-game. */
function displayStats(player: Player): typeof player.stats {
  if (state.statsMode === "pg") return player.stats;
  const rp = player as unknown as import("./nbaLoader").RealPlayer;
  const mpg = rp.mpg ?? 0;
  if (mpg <= 0) return player.stats;
  const scale = 36 / mpg;
  const s = player.stats;
  const rd = (v: number) => Math.round(v * scale * 10) / 10;
  return {
    pts:     rd(s.pts),
    threes:  rd(s.threes),
    threepa: rd(s.threepa),
    fga:     rd(s.fga),
    fgm:     rd(s.fgm),
    fta:     rd(s.fta),
    ftm:     rd(s.ftm),
    orb:     rd(s.orb),
    drb:     rd(s.drb),
    reb:     rd(s.reb),
    ast:     rd(s.ast),
    stl:     rd(s.stl),
    blk:     rd(s.blk),
    tov:     rd(s.tov),
    pf:      rd(s.pf),
  };
}

/** Convert a season-end year to "YY-YY" display.  2010 → "09-10" */
function seasonLabel(year: number): string {
  const end = String(year).slice(2);
  const start = String(year - 1).slice(2);
  return `${start}-${end}`;
}

/** Return the 3-letter team abbreviation for a player, if real data is attached. */
function teamAbbrForPlayer(player: Player): string {
  const rp = player as unknown as RealPlayer;
  if (rp.teamKey) return teamAbbr(rp.teamKey);
  return "—";
}

function rankForTeam(teamId: string): number | null {
  const index = state.standings.findIndex((standing) => standing.teamId === teamId);
  return index >= 0 ? index + 1 : null;
}

function avg(total: number, standing: Standing): string {
  return (total / Math.max(1, standing.wins + standing.losses)).toFixed(1);
}

function setSeedParam(seed: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set("seed", seed);
  window.history.replaceState(null, "", url);
}

// ---------------------------------------------------------------------------
// Async bootstrap — load NBA data first, then start the game
// ---------------------------------------------------------------------------

(async () => {
  // Show a loading state while JSON is being fetched
  const app = document.querySelector<HTMLDivElement>("#app");
  if (app) {
    app.innerHTML = `
      <main class="loading-screen" aria-busy="true">
        <span class="logo logo-lg" aria-hidden="true">BK</span>
        <h1>Ball Knowledge</h1>
        <p>Loading NBA data…</p>
        <span class="spinner" aria-hidden="true"></span>
      </main>`;
  }

  try {
    await loadNBAData();
  } catch (err) {
    console.warn("Could not load NBA data, using synthetic fallback:", err);
  }

  // Re-build initial draft pool now that real data is available
  state.draftPool = buildTierPool(state.leagueIndex, state.rng.fork(`fa-${state.leagueIndex}-${state.seasonYear}`), 999);

  // Tick timer every second using wall-clock math so tab-switch pauses don't skew it
  setInterval(() => {
    const el = document.querySelector<HTMLElement>("#timer-display");
    if (el) el.textContent = formatTimer(getTimerMs());
  }, 1000);

  document.addEventListener("keydown", onKeydown);
  document.fonts?.ready.then(() => {
    const appEl = document.querySelector<HTMLElement>("#app");
    if (appEl) fitNames(appEl);
  });
  window.addEventListener("resize", onResize);

  render();
})();
