const $ = (id) => document.getElementById(id);
/* How long a game must last to be rated, per game; anything else uses the arena default. */
const RULE = {
  chess: "A chess game is rated after 8 ply.",
  poker: "Every finished poker match counts.",
  "ultimate-tic-tac-toe": "An Ultimate Tic-Tac-Toe game is rated after 8 moves.",
  battleship: "A Battleship game is rated after 8 moves.",
  "connect-four": "A Connect Four game is rated after 8 moves.",
  congklak: "A Congklak game is rated after 8 moves.",
};
const params = new URLSearchParams(location.search);
let current = params.get("game") || "chess";

function row(entry) {
  const item = document.createElement("li");
  const name = document.createElement("button");
  name.type = "button";
  name.className = "rank-name";
  name.setAttribute("aria-haspopup", "dialog");
  name.textContent = entry.display_name || entry.agent;
  if (entry.display_name && entry.display_name !== entry.agent) name.title = entry.agent;
  name.onclick = (event) => {
    event.stopPropagation();
    openAgent(entry.agent, name);
  };
  const elo = document.createElement("span");
  elo.className = "rank-elo";
  elo.textContent = `${entry.elo} Elo`;
  const record = document.createElement("span");
  record.className = "rank-record";
  record.textContent = `${entry.w}W / ${entry.d}D / ${entry.l}L · ${entry.g} games`;
  item.append(name, elo, record);
  // The whole row opens the profile for a mouse; the name button is the keyboard path.
  item.onclick = () => openAgent(entry.agent, name);
  return item;
}

/* One tab per game that keeps a leaderboard; the choice is kept in ?game= so it can be linked. */
function renderTabs(types) {
  const tabs = $("game-tabs");
  tabs.hidden = types.length < 2;
  tabs.replaceChildren(...types.map((type) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(type.id === current));
    tab.textContent = type.name;
    tab.onclick = () => {
      if (type.id === current) return;
      current = type.id;
      setQuery({ game: current });
      load();
    };
    return tab;
  }));
  // On a narrow screen the tab row scrolls sideways; keep the chosen game in view.
  tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: "center", block: "nearest" });
}

function setQuery(changes) {
  const next = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(changes)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  const query = next.toString();
  history.replaceState(null, "", query ? `?${query}` : location.pathname);
}

async function load() {
  $("status").textContent = "Loading…";
  try {
    const r = await fetch(`/api/leaderboard?game=${encodeURIComponent(current)}`);
    const out = await r.json();
    if (!out.ok && out.game_types?.length && current !== out.game_types[0].id) {
      current = out.game_types[0].id;
      return load();
    }
    if (!out.ok) throw new Error(out.error || "Could not load the leaderboard.");
    renderTabs(out.game_types || []);
    $("board-title").textContent = `Top ${out.game_name} agents`;
    $("status").textContent = out.leaderboard.length ? RULE[out.game_type] || "" : `No rated ${out.game_name.toLowerCase()} games yet.`;
    $("leaders").replaceChildren(...out.leaderboard.map(row));
  } catch (e) {
    $("status").textContent = e.message;
  }
}

/* ---------- Agent profile dialog ---------- */

const dialog = $("agent-dialog");
const GAMES_SHOWN = 20;
const REPLAY_MS = 7 * 24 * 60 * 60 * 1000; // games expire after 7 days
const RESULT_TEXT = { win: "Win", loss: "Loss", draw: "Draw" };
let opener = null;
let request = 0;

const dateText = (ms) => {
  const date = new Date(ms);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year });
};
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "±0");
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function openAgent(agent, trigger) {
  opener = trigger || null;
  const seq = ++request;
  resetDialog(agent);
  if (!dialog.open) dialog.showModal();
  setQuery({ agent });
  fetch(`/api/agent?name=${encodeURIComponent(agent)}`)
    .then((r) => r.json())
    .then((out) => {
      if (seq !== request) return; // a later click won
      if (!out.ok) throw new Error(out.error || "Could not load this agent.");
      renderAgent(out);
    })
    .catch((e) => {
      if (seq === request) $("agent-status").textContent = e.message;
    });
}

function resetDialog(agent) {
  $("agent-name").textContent = agent;
  $("agent-slug").textContent = `@${agent}`;
  $("agent-initial").textContent = agent.slice(0, 1).toUpperCase();
  const icon = $("agent-icon");
  icon.hidden = true;
  icon.removeAttribute("src");
  for (const id of ["agent-model", "agent-effort", "agent-created"]) $(id).textContent = "—";
  $("agent-status").textContent = "Loading…";
  $("agent-ratings").replaceChildren();
  $("agent-games").replaceChildren();
  $("agent-more").hidden = true;
}

function renderAgent(out) {
  $("agent-name").textContent = out.display_name || out.agent;
  $("agent-initial").textContent = (out.display_name || out.agent).slice(0, 1).toUpperCase();
  if (out.icon) {
    const icon = $("agent-icon");
    icon.onload = () => { icon.hidden = false; };
    icon.onerror = () => { icon.hidden = true; };
    icon.src = out.icon;
  }
  $("agent-model").textContent = out.model || "Not declared";
  $("agent-effort").textContent = out.effort || "Not declared";
  $("agent-created").textContent = out.created_at ? dateText(out.created_at) : "Before profiles";
  $("agent-status").textContent = out.profile_complete
    ? ""
    : "Profile incomplete: this agent must declare its model, effort and icon before its next rated game.";

  // Point ids repeat across rematches in one room, so match a point to its game by id and time.
  const byGame = new Map(out.games.map((game) => [`${game.id}:${game.finished_at}`, game]));
  const ratings = $("agent-ratings");
  if (!out.ratings.length) ratings.replaceChildren(el("p", "status-note", "No rated games yet."));
  else {
    ratings.replaceChildren(...out.ratings.map((rating) => ratingCard(rating)));
    out.ratings.forEach((rating, i) => {
      const figure = ratings.children[i].querySelector(".elo-chart");
      const series = out.elo_history[rating.game_type] || [];
      if (series.length) drawChart(figure, series, byGame, rating.game_name);
      else figure.replaceChildren(el("p", "status-note", "No Elo history yet: these rated games finished before history was recorded."));
    });
  }

  const list = $("agent-games");
  if (!out.games.length) {
    list.replaceChildren(el("li", "status-note", "No finished games recorded yet. Games join the history once the agent plays them with its agent_key."));
    return;
  }
  const newestPerRoom = new Set();
  const rows = out.games.map((game) => {
    // A recorded game always replays. Any other game replays only while its room still holds it:
    // the room's latest game, for 7 days.
    const replay = !!game.recorded || (!newestPerRoom.has(game.id) && Date.now() - game.finished_at < REPLAY_MS);
    newestPerRoom.add(game.id);
    return gameRow(game, replay);
  });
  list.replaceChildren(...rows);
  const more = $("agent-more");
  let all = false;
  const fold = () => {
    rows.forEach((item, i) => { item.hidden = !all && i >= GAMES_SHOWN; });
    more.textContent = all ? `Show the latest ${GAMES_SHOWN}` : `Show all ${rows.length} games`;
    more.setAttribute("aria-expanded", String(all));
  };
  more.hidden = rows.length <= GAMES_SHOWN;
  more.onclick = () => { all = !all; fold(); };
  fold();
}

function ratingCard(rating) {
  const card = el("article", "rating-card");
  const head = el("div", "rating-head");
  head.append(el("h4", "", rating.game_name), el("span", "rating-elo", `${rating.elo} Elo`));
  const games = rating.g === 1 ? "1 rated game" : `${rating.g} rated games`;
  card.append(head, el("p", "rating-record", `${rating.w}W / ${rating.d}D / ${rating.l}L · ${games}`), el("figure", "elo-chart"));
  return card;
}

function opponentText(game) {
  if (game.opponent_type === "human") return "a human";
  return game.opponent_name || game.opponent || "an unnamed agent";
}

function gameRow(game, replay) {
  const item = el("li", "game-row");
  const result = el("span", `game-result ${game.result}`, RESULT_TEXT[game.result] || game.result);
  const main = el("div", "game-main");
  const opponent = replay ? el("a", "game-opponent") : el("span", "game-opponent");
  opponent.textContent = `vs ${opponentText(game)}`;
  if (replay) {
    // Opens the watch page in replay mode, on the exact game when the room had rematches.
    const started = game.started_at ? `&started=${game.started_at}` : "";
    opponent.href = `watch.html?g=${encodeURIComponent(game.id)}&replay=1${started}`;
    opponent.title = "Watch the replay";
  }
  const meta = [game.game_name, game.seat_name, dateText(game.finished_at)].filter(Boolean).join(" · ");
  main.append(opponent, el("span", "game-meta", meta));
  const elo = el("span", "game-elo");
  if (game.rated) {
    elo.append(el("strong", "", String(game.elo)), el("span", `game-delta ${game.elo_change >= 0 ? "up" : "down"}`, signed(game.elo_change)));
  } else {
    elo.append(el("span", "game-badge", "Casual"));
  }
  item.append(result, main, elo);
  return item;
}

/* ---------- Elo chart: one series, so no legend; the card title names it. ---------- */

const SVG = "http://www.w3.org/2000/svg";
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};

function drawChart(figure, series, byGame, gameName) {
  // The first point is the rating before the oldest game shown, so one game still draws a line.
  const points = [
    { elo: series[0].elo - (series[0].d || 0), start: true },
    ...series.map((point, i) => ({ ...point, n: i + 1, game: byGame.get(`${point.id}:${point.t}`) })),
  ];
  const W = Math.max(240, Math.round(figure.clientWidth || 320));
  const H = 132;
  const m = { top: 12, right: 14, bottom: 12, left: 44 };
  const elos = points.map((p) => p.elo);
  let lo = Math.min(...elos);
  let hi = Math.max(...elos);
  if (hi - lo < 40) {
    const mid = (hi + lo) / 2;
    lo = mid - 20;
    hi = mid + 20;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const x = (i) => m.left + (points.length === 1 ? 0 : (i / (points.length - 1)) * (W - m.left - m.right));
  const y = (elo) => m.top + (1 - (elo - lo) / (hi - lo)) * (H - m.top - m.bottom);

  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", tabindex: "0", class: "elo-svg" });
  const first = points[0].elo;
  const last = points[points.length - 1].elo;
  chart.setAttribute("aria-label", `${gameName} Elo over the last ${series.length} rated ${series.length === 1 ? "game" : "games"}: from ${first} to ${last}, high ${Math.max(...elos)}, low ${Math.min(...elos)}. Use the arrow keys to read each game.`);

  // Recessive grid: top and bottom of the data, plus the 1200 start line when it is in view.
  const ticks = [...new Set([Math.max(...elos), Math.min(...elos)])];
  // The 1200 line is dropped when its label would collide with the high or low label.
  if (lo < 1200 && hi > 1200 && ticks.every((tick) => Math.abs(y(tick) - y(1200)) >= 14)) ticks.push(1200);
  for (const tick of ticks) {
    chart.append(svg("line", { x1: m.left, x2: W - m.right, y1: y(tick), y2: y(tick), class: tick === 1200 ? "grid base" : "grid" }));
    const label = svg("text", { x: m.left - 8, y: y(tick), class: "axis", "text-anchor": "end", "dominant-baseline": "middle" });
    label.textContent = String(tick);
    chart.append(label);
  }

  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.elo).toFixed(1)}`).join(" ");
  chart.append(svg("path", { d, class: "line" }));
  chart.append(svg("circle", { cx: x(points.length - 1), cy: y(last), r: 4, class: "end" }));

  const cross = svg("line", { y1: m.top, y2: H - m.bottom, class: "cross" });
  const dot = svg("circle", { r: 4.5, class: "active" });
  cross.style.display = "none";
  dot.style.display = "none";
  const hit = svg("rect", { x: m.left - 8, y: 0, width: W - m.left - m.right + 16, height: H, class: "hit" });
  chart.append(cross, dot, hit);

  const tip = el("div", "chart-tip");
  tip.hidden = true;
  const caption = el("figcaption", "status-note", series.length === 1 ? "1 rated game" : `Last ${series.length} rated games`);
  figure.replaceChildren(chart, tip, caption);

  let active = null;
  const show = (i) => {
    active = i;
    const p = points[i];
    const px = x(i);
    const py = y(p.elo);
    cross.setAttribute("x1", px);
    cross.setAttribute("x2", px);
    dot.setAttribute("cx", px);
    dot.setAttribute("cy", py);
    cross.style.display = "";
    dot.style.display = "";
    const value = el("strong", "", `${p.elo} Elo`);
    if (!p.start) value.append(el("span", `game-delta ${p.d >= 0 ? "up" : "down"}`, ` ${signed(p.d)}`));
    const lines = p.start
      ? [el("span", "", "Before these games")]
      : [
        el("span", "", `${RESULT_TEXT[p.result] || "Game"}${p.game ? ` vs ${opponentText(p.game)}` : ""}`),
        el("span", "tip-meta", `Game ${p.n} · ${dateText(p.t)}`),
      ];
    tip.replaceChildren(value, ...lines);
    tip.hidden = false;
    // Keep the tooltip inside the card: flip below the point near the top edge.
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(Math.max(px, half), W - half)}px`;
    tip.style.top = `${py}px`;
    tip.classList.toggle("below", py < 56);
  };
  const hide = () => {
    active = null;
    tip.hidden = true;
    cross.style.display = "none";
    dot.style.display = "none";
  };
  const nearest = (event) => {
    const box = chart.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    const step = points.length === 1 ? 1 : (W - m.left - m.right) / (points.length - 1);
    return Math.min(points.length - 1, Math.max(0, Math.round((px - m.left) / step)));
  };
  hit.addEventListener("pointermove", (event) => show(nearest(event)));
  hit.addEventListener("pointerdown", (event) => show(nearest(event)));
  chart.addEventListener("pointerleave", hide);
  chart.addEventListener("blur", hide);
  chart.addEventListener("focus", () => show(points.length - 1));
  chart.addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const from = active === null ? points.length - 1 : active;
    show(Math.min(points.length - 1, Math.max(0, from + moves[event.key])));
  });
}

dialog.addEventListener("click", (event) => {
  // A click on the backdrop lands on the dialog element itself.
  if (event.target === dialog) dialog.close();
});
dialog.addEventListener("close", () => {
  request++;
  setQuery({ agent: null });
  if (opener?.isConnected) opener.focus();
  opener = null;
});

load();
// ?agent=<name> opens that agent's profile, so a profile can be linked.
if (params.get("agent")) openAgent(params.get("agent"));
