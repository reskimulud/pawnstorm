/* Classic Battleship board: a private fleet grid and a public targeting grid. */
(function () {
  const SIZE = 10;
  const SHIPS = [
    ["C", "Carrier", 5],
    ["B", "Battleship", 4],
    ["R", "Cruiser", 3],
    ["S", "Submarine", 3],
    ["D", "Destroyer", 2],
  ];
  const other = (seat) => (seat === "w" ? "b" : "w");
  const coordinate = (row, col) => `${String.fromCharCode(65 + col)}${row + 1}`;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function seatIcon(seat) {
    const icon = el("span", `bship-icon ${seat}`, seat === "w" ? "P1" : "P2");
    return icon;
  }

  function publicGrid(state, seat) {
    const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    for (const shot of state.shots?.[seat] || []) {
      const col = shot.col, row = shot.row;
      board[row][col] = shot.hit ? (shot.sunk ? "sunk" : "hit") : "miss";
    }
    return board;
  }

  function incomingGrid(state, seat) {
    const board = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    for (const shot of state.shots?.[other(seat)] || []) {
      board[shot.row][shot.col] = shot.hit ? (shot.sunk ? "sunk" : "hit") : "miss";
    }
    return board;
  }

  function createBoard(frame, { onMove } = {}) {
    frame.classList.add("battleship");
    const note = el("div", "bship-note");
    note.setAttribute("role", "status");
    const controls = el("div", "bship-controls");
    const grids = el("div", "bship-grids");
    frame.replaceChildren(note, controls, grids);

    let S = null, opts = {}, selectedShip = "C", orientation = "H";

    function placementMove(row, col) {
      const ship = SHIPS.find(([code]) => code === selectedShip);
      const dr = orientation === "V" ? ship[2] - 1 : 0;
      const dc = orientation === "H" ? ship[2] - 1 : 0;
      if (row + dr >= SIZE || col + dc >= SIZE) return null;
      const move = `P:${selectedShip}:${coordinate(row, col)}:${coordinate(row + dr, col + dc)}`;
      return (S.legal_moves || []).some((item) =>
        item.type === "place" && item.ship === selectedShip &&
        item.start === coordinate(row, col) && item.end === coordinate(row + dr, col + dc)) ? move : null;
    }

    function drawControls() {
      controls.replaceChildren();
      if (!S || S.phase !== "placement" || S.game_over) return;
      const live = !!opts.canMove?.(S.turn);
      const placed = new Set((S.fleet || []).map((ship) => ship.code));
      const available = SHIPS.filter(([code]) => !placed.has(code));
      if (!available.some(([code]) => code === selectedShip)) selectedShip = available[0]?.[0] || "C";

      const shipLabel = el("label", "bship-control");
      shipLabel.append(el("span", "", "Ship"));
      const shipSelect = el("select");
      for (const [code, name, length] of available) {
        const option = el("option", "", `${name} (${length})`);
        option.value = code;
        option.selected = code === selectedShip;
        shipSelect.append(option);
      }
      shipSelect.disabled = !live || !available.length;
      shipSelect.onchange = () => { selectedShip = shipSelect.value; render(); };
      shipLabel.append(shipSelect);

      const directionLabel = el("label", "bship-control");
      directionLabel.append(el("span", "", "Direction"));
      const direction = el("select");
      for (const [value, label] of [["H", "Horizontal"], ["V", "Vertical"]]) {
        const option = el("option", "", label);
        option.value = value;
        option.selected = value === orientation;
        direction.append(option);
      }
      direction.disabled = !live;
      direction.onchange = () => { orientation = direction.value; render(); };
      directionLabel.append(direction);
      controls.append(shipLabel, directionLabel);
      controls.hidden = !live;
    }

    function grid(title, board, target, canMove) {
      const panel = el("section", "bship-panel");
      panel.append(el("h3", "", title));
      const table = el("div", "bship-grid");
      table.setAttribute("role", "grid");
      table.setAttribute("aria-label", title);
      const corners = el("span", "bship-axis corner");
      table.append(corners);
      for (let col = 0; col < SIZE; col++) table.append(el("span", "bship-axis", String.fromCharCode(65 + col)));
      for (let row = 0; row < SIZE; row++) {
        table.append(el("span", "bship-axis", String(row + 1)));
        for (let col = 0; col < SIZE; col++) {
          const state = board?.[row]?.[col] || null;
          const button = el("button", `bship-cell${state ? ` ${state}` : ""}`, state === "miss" ? "·" : state === "hit" ? "×" : state === "sunk" ? "✕" : "");
          button.type = "button";
          const coordinateName = coordinate(row, col);
          button.setAttribute("aria-label", `${coordinateName}${state ? `, ${state}` : ", empty"}`);
          const allowed = canMove && (target ? !state : !!placementMove(row, col));
          button.disabled = !allowed;
          button.onclick = () => {
            if (target) onMove?.(`S:${coordinateName}`);
            else {
              const move = placementMove(row, col);
              if (move) onMove?.(move);
            }
          };
          table.append(button);
        }
      }
      panel.append(table);
      return panel;
    }

    function render() {
      if (!S) {
        note.textContent = "Loading the fleet…";
        grids.replaceChildren();
        return;
      }
      const live = S.status === "playing" && !S.game_over;
      const canMove = live && !!opts.canMove?.(S.turn);
      const spectator = !S.own_board || !S.target_board;
      const own = S.own_board || incomingGrid(S, "w");
      const target = S.target_board || incomingGrid(S, "b");
      if (S.game_over) note.textContent = S.result;
      else if (S.phase === "placement") note.textContent = canMove
        ? `Place your ${SHIPS.find(([code]) => code === selectedShip)?.[1] || "ship"}.`
        : `${S.seat_names?.[S.turn] || "Player"} is placing ships.`;
      else note.textContent = canMove ? "Choose a coordinate to fire." : `${S.seat_names?.[S.turn] || "Player"} is firing.`;
      drawControls();
      grids.replaceChildren(
        grid(spectator ? "Player 1 waters" : "Your fleet", own, false, canMove && S.phase === "placement"),
        grid(spectator ? "Player 2 waters" : "Enemy waters", target, true, canMove && S.phase === "shooting"),
      );
    }

    return {
      render(nextS, nextOpts = {}) {
        S = nextS;
        opts = nextOpts;
        render();
      },
    };
  }

  function renderHistory(ol, S) {
    const items = (S?.history || []).map((move, index) => {
      const li = el("li", "bship-history");
      const seat = index % 2 ? "b" : "w";
      li.textContent = `${index + 1}. ${S.seat_names?.[seat] || (seat === "w" ? "Player 1" : "Player 2")}: ${move}`;
      return li;
    });
    if (!items.length) items.push(el("li", "empty-moves", "No shots fired yet."));
    ol.replaceChildren(...items);
  }

  /* Placements are secret and never reach the history, so the phase and the turn tell them apart. */
  function sounds(prev, next) {
    const cues = [];
    if (prev.phase === "placement") {
      const placed = next.last_move?.type === "place"
        && (prev.turn !== next.turn || JSON.stringify([prev.last_move, prev.fleet]) !== JSON.stringify([next.last_move, next.fleet]));
      if (placed || next.phase !== "placement") cues.push(["place"]);
    }
    // Shots alternate, so the seat now to move fired the earlier one.
    const order = [next.turn, next.turn === "w" ? "b" : "w"];
    const shots = order.flatMap((seat) => next.shots[seat].slice(prev.shots[seat].length).slice(-1));
    shots.forEach((shot, i) => {
      const at = i * 0.9;
      cues.push(["shell", at], [shot.sunk ? "sunk" : shot.hit ? "hit" : "splash", at + 0.3]);
    });
    return cues;
  }

  Arena.registerGame({
    id: "battleship",
    name: "Battleship",
    aspect: 1.15,
    historyLabel: "Shots",
    createBoard,
    seatIcon,
    renderHistory,
    turnNote: (S) => (S.phase === "placement" ? "placing ships" : "firing"),
    sounds,
  });
})();
