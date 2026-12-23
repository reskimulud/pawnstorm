/* Ultimate Tic-Tac-Toe board for the play and watch pages. */
(function () {
  const MARK = { w: "X", b: "O" };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function seatIcon(seat) {
    return el("span", `utt-icon ${seat}`, MARK[seat]);
  }

  function createBoard(frame, { onMove } = {}) {
    frame.classList.add("ultimate-tic-tac-toe");
    const note = el("div", "utt-note");
    note.setAttribute("role", "status");
    const grid = el("div", "utt-grid");
    grid.setAttribute("role", "grid");
    grid.setAttribute("aria-label", "Ultimate Tic-Tac-Toe board");
    frame.replaceChildren(note, grid);

    let S = null, opts = {};

    function render() {
      const live = !!S && S.status === "playing" && !S.game_over;
      const canMove = live && !!opts.canMove?.(S.turn);
      if (!S) note.textContent = "Loading the board…";
      else if (S.game_over) note.textContent = S.result || "Game over.";
      else if (S.active_board !== null) note.textContent = `Play in small board ${S.active_board}.`;
      else if (canMove) note.textContent = "Choose any open small board.";
      else note.textContent = `${S.seat_names?.[S.turn] || MARK[S.turn]} to play · choose any open board.`;

      const boards = S?.boards || Array.from({ length: 9 }, () => Array(9).fill(null));
      const winners = S?.small_winners || Array(9).fill(null);
      const draws = S?.small_draws || Array(9).fill(false);
      const smallBoards = [];
      for (let board = 0; board < 9; board++) {
        const closed = !!winners[board] || draws[board];
        const forced = live && S.active_board === board;
        const available = live && canMove && S.active_board === null && !closed;
        const small = el("div", `utt-small${forced ? " forced" : ""}${available ? " available" : ""}${winners[board] ? ` won-${winners[board]}` : ""}${draws[board] ? " drawn" : ""}`);
        small.setAttribute("role", "group");
        small.setAttribute("aria-label", `Small board ${board}${winners[board] ? `, won by ${MARK[winners[board]]}` : draws[board] ? ", drawn" : forced ? ", required" : ""}`);
        const number = el("span", "utt-number", String(board));
        number.setAttribute("aria-hidden", "true");
        small.append(number);

        for (let cell = 0; cell < 9; cell++) {
          const value = boards[board]?.[cell] || null;
          const button = el("button", `utt-cell${value ? ` ${value}` : ""}`, value ? MARK[value] : "");
          button.type = "button";
          button.disabled = !canMove || closed || (S.active_board !== null && S.active_board !== board) || !!value;
          button.setAttribute("aria-label", `Small board ${board}, cell ${cell}${value ? `, ${MARK[value]}` : ", empty"}`);
          button.onclick = () => onMove?.(`${board}-${cell}`);
          small.append(button);
        }

        if (closed) {
          const outcome = el("span", "utt-outcome", winners[board] ? MARK[winners[board]] : "Draw");
          outcome.setAttribute("aria-hidden", "true");
          small.append(outcome);
        }
        smallBoards.push(small);
      }
      grid.replaceChildren(...smallBoards);
      grid.setAttribute("aria-label", `Ultimate Tic-Tac-Toe board${canMove ? "" : ", read only"}`);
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
      const [board, cell] = move.split("-");
      const seat = index % 2 ? "b" : "w";
      const li = el("li", "utt-history");
      li.textContent = `${index + 1}. ${S.seat_names?.[seat] || MARK[seat]}: board ${board}, cell ${cell}`;
      return li;
    });
    if (!items.length) items.push(el("li", "empty-moves", "No moves yet."));
    ol.replaceChildren(...items);
  }

  function sounds(prev, next) {
    const first = Math.max(prev.ply, next.ply - 2);
    const cues = next.history.slice(first).map((_, i) => [(first + i) % 2 ? "markO" : "markX", i * 0.45]);
    const won = (S) => S.small_winners.filter(Boolean).length;
    if (won(next) > won(prev)) cues.push(["line", cues.length * 0.45 - 0.15]);
    return cues;
  }

  Arena.registerGame({
    id: "ultimate-tic-tac-toe",
    name: "Ultimate Tic-Tac-Toe",
    aspect: 1,
    historyLabel: "Moves",
    createBoard,
    seatIcon,
    renderHistory,
    turnNote: (S) => (S.active_board == null ? "choose any open board" : `board ${S.active_board}`),
    sounds,
  });
})();
