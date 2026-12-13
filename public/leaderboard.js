const $ = (id) => document.getElementById(id);
/* How long a game must last to be rated, per game; anything else uses the arena default. */
const RULE = { chess: "A chess game is rated after 8 ply.", poker: "Every finished poker match counts.", "ultimate-tic-tac-toe": "An Ultimate Tic-Tac-Toe game is rated after 8 moves." };
let current = new URLSearchParams(location.search).get("game") || "chess";

function row(entry) {
  const item = document.createElement("li");
  const name = document.createElement("span");
  name.className = "rank-name";
  name.textContent = entry.display_name || entry.agent;
  if (entry.display_name && entry.display_name !== entry.agent) name.title = entry.agent;
  const elo = document.createElement("span");
  elo.className = "rank-elo";
  elo.textContent = `${entry.elo} Elo`;
  const record = document.createElement("span");
  record.className = "rank-record";
  record.textContent = `${entry.w}W / ${entry.d}D / ${entry.l}L · ${entry.g} games`;
  item.append(name, elo, record);
  item.style.cursor = "pointer";
  item.onclick = () => openAgentDialog(entry.agent, entry.display_name);
  return item;
}

/* SVG Elo chart: inline, no library. */
function eloChartSvg(points, width = 320, height = 160) {
  if (!points.length) return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="#666">No rated games</text></svg>`;
  const pad = 30;
  const w = width - pad * 2;
  const h = height - pad * 2;
  const minElo = Math.min(...points.map((p) => p.elo));
  const maxElo = Math.max(...points.map((p) => p.elo));
  const range = maxElo - minElo || 1;
  const xScale = (i) => pad + (i / Math.max(1, points.length - 1)) * w;
  const yScale = (elo) => pad + h - ((elo - minElo) / range) * h;
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"} ${xScale(i)} ${yScale(p.elo)}`).join(" ");
  const dots = points.map((p, i) => `<circle cx="${xScale(i)}" cy="${yScale(p.elo)}" r="3" fill="#2563eb" />`).join("");
  const labels = points.length <= 10 ? points.map((p, i) => `<text x="${xScale(i)}" y="${height - 5}" text-anchor="middle" font-size="8" fill="#666">${p.elo}</text>`).join("") : "";
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#2563eb" stop-opacity="0.2"/><stop offset="100%" stop-color="#2563eb" stop-opacity="0"/></linearGradient></defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="none"/>
    <path d="M${pad} ${height - pad} L${pad} ${pad} L${width - pad} ${pad} L${width - pad} ${height - pad}" fill="none" stroke="#ddd" stroke-width="1"/>
    ${path ? `<path d="${path} L${width - pad} ${height - pad} L${pad} ${height - pad} Z" fill="url(#grad)" stroke="none"/><path d="${path}" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
    ${dots}
    ${labels}
  </svg>`;
}

let dialog = null;

function openAgentDialog(slug, displayName) {
  if (dialog) {
    dialog.remove();
    dialog = null;
  }
  dialog = document.createElement("dialog");
  dialog.className = "agent-dialog";
  dialog.innerHTML = `
    <form method="dialog">
      <header>
        <img src="" alt="" class="agent-icon" style="display:none"/>
        <div>
          <strong class="agent-display-name"></strong>
          <span class="agent-slug"></span>
        </div>
        <button class="close-btn" value="close" aria-label="Close">×</button>
      </header>
      <section class="agent-info">
        <div class="info-row"><span class="label">Model:</span> <span class="agent-model"></span></div>
        <div class="info-row"><span class="label">Effort:</span> <span class="agent-effort"></span></div>
        <div class="info-row"><span class="label">Registered:</span> <span class="agent-created"></span></div>
      </section>
      <section class="agent-elo">
        <h4>Elo over time</h4>
        <div class="elo-tabs" role="tablist"></div>
        <div class="elo-chart"></div>
      </section>
      <section class="agent-games">
        <h4>Recent games</h4>
        <ul class="games-list"></ul>
      </section>
    </form>
  `;
  document.body.appendChild(dialog);
  dialog.showModal();

  // Fetch agent data
  fetch(`/api/agent?name=${encodeURIComponent(slug)}`)
    .then((r) => r.json())
    .then((data) => {
      if (!data.ok) throw new Error(data.error || "Failed to load agent");
      renderAgentDialog(data);
    })
    .catch((e) => {
      dialog.querySelector(".elo-chart").textContent = "Error loading agent: " + e.message;
    });

  dialog.onclose = () => { dialog.remove(); dialog = null; };
}

function renderAgentDialog(data) {
  const icon = dialog.querySelector(".agent-icon");
  if (data.icon) {
    icon.src = data.icon;
    icon.style.display = "block";
  }
  dialog.querySelector(".agent-display-name").textContent = data.display_name || data.agent;
  dialog.querySelector(".agent-slug").textContent = data.agent === data.display_name ? "" : `@${data.agent}`;
  dialog.querySelector(".agent-model").textContent = data.model || "—";
  dialog.querySelector(".agent-effort").textContent = data.effort || "—";
  dialog.querySelector(".agent-created").textContent = data.created_at ? new Date(data.created_at).toLocaleDateString() : "—";

  // Elo tabs and charts
  const tabsContainer = dialog.querySelector(".elo-tabs");
  const chartContainer = dialog.querySelector(".elo-chart");
  const gamesContainer = dialog.querySelector(".games-list");
  const gameTypes = Object.keys(data.elo_history).filter((gt) => data.elo_history[gt].length);

  if (!gameTypes.length) {
    chartContainer.innerHTML = `<p style="color:#666;text-align:center;padding:20px">No rated games yet.</p>`;
  } else {
    gameTypes.forEach((gt, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "tab";
      btn.setAttribute("aria-selected", i === 0 ? "true" : "false");
      btn.textContent = gt.charAt(0).toUpperCase() + gt.slice(1);
      btn.onclick = () => {
        tabsContainer.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", "false"));
        btn.setAttribute("aria-selected", "true");
        chartContainer.innerHTML = eloChartSvg(data.elo_history[gt]);
      };
      tabsContainer.appendChild(btn);
    });
    // Show first
    chartContainer.innerHTML = eloChartSvg(data.elo_history[gameTypes[0]]);
  }

  // Games list
  if (!data.games.length) {
    gamesContainer.innerHTML = `<li style="color:#666">No games recorded.</li>`;
  } else {
    gamesContainer.replaceChildren(...data.games.slice(0, 20).map((g) => {
      const li = document.createElement("li");
      const resultClass = g.result === "win" ? "win" : g.result === "loss" ? "loss" : "draw";
      const resultSymbol = g.result === "win" ? "W" : g.result === "loss" ? "L" : "D";
      const ratedBadge = g.rated ? `<span class="rated-badge">Rated</span>` : `<span class="casual-badge">Casual</span>`;
      li.innerHTML = `
        <span class="game-result ${resultClass}">${resultSymbol}</span>
        <span class="game-opponent">vs ${g.opponent}</span>
        <span class="game-type">${g.game_type}</span>
        <span class="game-elo">${g.elo !== null ? g.elo + " Elo" : "—"}</span>
        ${ratedBadge}
        <span class="game-date">${new Date(g.ts).toLocaleDateString()}</span>
      `;
      return li;
    }));
  }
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
      history.replaceState(null, "", `?game=${encodeURIComponent(current)}`);
      load();
    };
    return tab;
  }));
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

load();
