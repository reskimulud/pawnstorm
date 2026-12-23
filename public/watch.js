/* Spectator page: read-only board, clocks, moves with comments, and the game record. */
const { $ } = Arena;
const PARAMS = new URLSearchParams(location.search);
const GID = PARAMS.get("g");
/* ?replay=1 steps through a finished game; &started=<ms> picks one game of a room that had rematches. */
const WANT_REPLAY = PARAMS.has("replay");
const REPLAY_STEP_MS = 1000;
let replay = null; // { frames, comments, index, timer } while a replay is on screen
let S = null, flipped = false, flipChosen = false, clockAnchor = 0, ratings = new Map();
let game = null, board = null;

function describeSeat(seat, info) {
  const label = Arena.seatName(S, seat);
  if (!info) return { name: label, meta: "" };
  const who = info.agent || (info.type === "human" ? (info.open ? "Open seat" : info.name || "Human player") : "Open seat");
  const bits = [label, info.type === "bot" ? "Built-in bot" : info.agent ? "AI agent" : info.type === "human" ? (info.open ? "Waiting for a player" : "Human") : "Waiting for agent"];
  if (info.agent && ratings.has(info.agent)) bits.push(`${ratings.get(info.agent)} Elo`);
  return { name: who, meta: bits.join(" · ") };
}

function statusText() {
  if (!game) return `This page cannot show ${S.game_name || S.game_type} games yet.`;
  if (S.status === "lobby") return "Waiting for the game to start.";
  if (S.game_over) return S.result;
  const note = game.turnNote?.(S);
  return `${Arena.seatName(S, S.turn)} to move${note ? `, ${note}` : ""}.`;
}

function render() {
  if (!S) return;
  const next = Arena.gameFor(S);
  if (next !== game || !board) {
    game = next;
    board = Arena.mountBoard(game, {});
  }
  Arena.placeSeats(flipped);
  board?.render(S, { flipped, canMove: () => false });
  Sfx.follow(S, game);
  $("status").textContent = statusText();
  $("flip").setAttribute("aria-pressed", String(flipped));
  // The PGN endpoint serves the room's current game, which may no longer be the one being replayed.
  $("pgn").hidden = !game?.recordLabel || !!replay;
  $("replay-link").hidden = !!replay || !S.game_over;
  $("replay-link").href = `watch.html?g=${encodeURIComponent(GID)}&replay=1`;
  if (game?.recordLabel && !$("pgn").classList.contains("copied")) $("pgn").querySelector(".label").textContent = `Copy ${game.recordLabel}`;
  Arena.renderPlayers(S, game, describeSeat);
  Arena.renderClocks(S, clockAnchor);
  Arena.renderMoves($("moves"), S, game);
  Arena.fitBoard();
}

/* ---------- Replay ---------- */

const ICON_PLAY = "M7 4l13 8-13 8z";
const ICON_PAUSE = "M8 4v16M16 4v16";

function showFrame(index) {
  replay.index = index;
  // Each frame gets its own revision so the board drops any selection from the one before.
  S = { ...replay.frames[index], rev: index, comments: replay.comments };
  clockAnchor = Date.now();
  loadRatings(S.game_type);
  if (!flipChosen) flipped = S.seats.b.type === "human" && S.seats.w.type !== "human";
  render();
  const last = replay.frames.length - 1;
  $("replay-prev").disabled = index === 0;
  $("replay-next").disabled = index === last;
  $("replay-progress").textContent = index === 0 ? `Start of play · ${last} moves` : `Move ${index} of ${last}`;
}

function syncReplayControls() {
  const playing = replay.timer !== null;
  const atEnd = replay.index >= replay.frames.length - 1;
  $("replay-toggle").querySelector(".label").textContent = playing ? "Pause" : atEnd ? "Play again" : "Play";
  $("replay-icon").setAttribute("d", playing ? ICON_PAUSE : ICON_PLAY);
  $("replay-toggle").setAttribute("aria-pressed", String(playing));
}

function pauseReplay() {
  clearInterval(replay.timer);
  replay.timer = null;
  syncReplayControls();
}

function playReplay() {
  clearInterval(replay.timer);
  replay.timer = setInterval(() => {
    showFrame(replay.index + 1);
    if (replay.index >= replay.frames.length - 1) pauseReplay();
  }, REPLAY_STEP_MS);
  syncReplayControls();
}

$("replay-toggle").onclick = () => {
  if (replay.timer !== null) return pauseReplay();
  if (replay.index >= replay.frames.length - 1) showFrame(0);
  playReplay();
};
/* Stepping by hand stops the autoplay first, so the board stays where the viewer put it. */
const stepReplay = (delta) => {
  pauseReplay();
  const next = Math.min(replay.frames.length - 1, Math.max(0, replay.index + delta));
  if (next !== replay.index) showFrame(next);
  syncReplayControls();
};
$("replay-prev").onclick = () => stepReplay(-1);
$("replay-next").onclick = () => stepReplay(1);
/* Left and right arrows step too. The board keeps its own arrow keys while one of its squares has focus. */
document.addEventListener("keydown", (e) => {
  if (!replay || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.target.closest?.("#board-frame, textarea, input, select")) return;
  e.preventDefault();
  stepReplay(e.key === "ArrowLeft" ? -1 : 1);
});
$("replay-restart").onclick = () => {
  showFrame(0);
  playReplay();
};

/* Returns true when the page is now a replay (or says why there is none), false to fall back to the
 * live view. Only a finished game replays; a game still in play is shown live. */
async function startReplay() {
  const started = PARAMS.get("started");
  const r = await fetch(`/api/game?g=${encodeURIComponent(GID)}&replay=1${started ? `&started=${encodeURIComponent(started)}` : ""}`);
  const out = await r.json();
  if (r.status === 409 && out.not_finished) {
    $("mode-text").textContent = "Spectating, read only. The replay opens once the game has finished.";
    return false;
  }
  if (!out.ok || !out.frames?.length) {
    $("status").textContent = out.error || "Could not load the replay.";
    return true;
  }
  replay = { frames: out.frames, comments: out.comments || {}, index: 0, timer: null };
  document.body.classList.add("replay-mode");
  $("replay-card").hidden = false;
  $("play-link").hidden = true;
  $("mode-text").textContent = "Replay, read only";
  showFrame(0);
  playReplay();
  return true;
}

async function pull() {
  const since = !S ? "" : S.game_over ? `&since=${S.rev}` : `&since=${S.rev}&wait=6`;
  const r = await fetch(`/api/game?g=${GID}${since}&spectator=1`);
  if (r.status === 304) return;
  const out = await r.json();
  if (!Arena.isState(out)) throw new Error(out.error || "Could not load game.");
  S = out;
  clockAnchor = Date.now();
  loadRatings(S.game_type);
  // Start from the human's side when a human plays the second seat, until the viewer flips it.
  if (!flipChosen) flipped = S.seats.b.type === "human" && S.seats.w.type !== "human";
  render();
}

/* Elo next to agent names comes from the leaderboard of the game being watched, loaded once. */
let ratingsFor = null;
async function loadRatings(gameType) {
  if (!gameType || ratingsFor === gameType) return;
  ratingsFor = gameType;
  try {
    const r = await fetch(`/api/leaderboard?game=${encodeURIComponent(gameType)}`);
    const out = await r.json();
    if (out.ok) {
      ratings = new Map(out.leaderboard.map((entry) => [entry.agent, entry.elo]));
      render();
    }
  } catch (e) {
    // Elo is optional for spectators; games without a leaderboard simply show none.
  }
}

$("flip").onclick = () => {
  flipped = !flipped;
  flipChosen = true;
  render();
};
$("pgn").onclick = async () => {
  const box = $("pgn-text");
  const r = await fetch(`/api/game?g=${GID}&format=pgn&spectator=1`);
  const text = r.ok ? await r.text() : "";
  if (!text) return Arena.copyText("", $("pgn"));
  const copied = await Arena.copyText(text, $("pgn"));
  // Without clipboard access, show the record so it can be copied by hand.
  box.hidden = copied;
  if (!copied) {
    box.value = text;
    box.focus();
    box.select();
  }
};

(async function boot() {
  if (!GID) {
    $("status").textContent = "Missing game id.";
    return;
  }
  $("play-link").href = `play.html?g=${GID}`;
  setInterval(() => Arena.renderClocks(S, clockAnchor), 250);
  if (WANT_REPLAY) {
    try {
      if (await startReplay()) return;
    } catch (e) {
      $("status").textContent = e.message;
      return;
    }
  }
  for (;;) {
    try {
      if (S) await Arena.tabVisible();
      await pull();
      // Only a rematch changes a finished game: look again when the viewer comes back to the tab.
      if (S?.game_over) await Arena.tabReturn();
    } catch (e) {
      $("status").textContent = e.message;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
})();
