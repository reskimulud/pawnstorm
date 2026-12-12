/* Spectator page: read-only board, clocks, moves with comments, and the game record. */
const { $ } = Arena;
const GID = new URLSearchParams(location.search).get("g");
let S = null, flipped = false, flipChosen = false, clockAnchor = 0, ratings = new Map();
let game = null, board = null;

function describeSeat(seat, info) {
  const label = Arena.seatName(S, seat);
  if (!info) return { name: label, meta: "" };
  const who = info.agent || (info.type === "human" ? (info.open ? "Open seat" : "Human player") : "Open seat");
  const bits = [label, info.agent ? "AI agent" : info.type === "human" ? (info.open ? "Waiting for a player" : "Human") : "Waiting for agent"];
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
  $("status").textContent = statusText();
  $("flip").setAttribute("aria-pressed", String(flipped));
  $("pgn").hidden = !game?.recordLabel;
  if (game?.recordLabel && !$("pgn").classList.contains("copied")) $("pgn").querySelector(".label").textContent = `Copy ${game.recordLabel}`;
  Arena.renderPlayers(S, game, describeSeat);
  Arena.renderClocks(S, clockAnchor);
  Arena.renderMoves($("moves"), S, game);
  Arena.fitBoard();
}

async function pull() {
  const r = await fetch(`/api/game?g=${GID}${S ? `&since=${S.rev}&wait=6` : ""}&spectator=1`);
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
  for (;;) {
    try {
      await pull();
    } catch (e) {
      $("status").textContent = e.message;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
})();
