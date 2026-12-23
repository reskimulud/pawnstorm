/* Poker table for the play and watch pages (heads-up No-Limit Hold'em). Reads the server's poker
 * fields (board, pot, bets, stacks, hole_cards, legal_moves, hand_log, last_hand) and plays
 * "fold", "check", "call", "bet N" or "raise N". Registers itself with Arena (public/arena.js). */
(function () {
  const SUIT = { s: "♠", h: "♥", d: "♦", c: "♣" };
  const SUIT_NAME = { s: "spades", h: "hearts", d: "diamonds", c: "clubs" };
  const RANK_NAME = { A: "Ace", K: "King", Q: "Queen", J: "Jack", T: "Ten" };
  const other = (seat) => (seat === "w" ? "b" : "w");
  const chips = (n) => Number(n || 0).toLocaleString("en-US");
  const short = (S, seat) => Arena.seatName(S, seat);

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  /* A face-up card ("As"), a face-down card (null), or an empty board slot ("slot"). */
  function card(code, extra = "") {
    if (code === "slot") return el("span", `pcard slot ${extra}`);
    if (!code) {
      const back = el("span", `pcard back ${extra}`);
      back.setAttribute("aria-label", "face-down card");
      return back;
    }
    const face = el("span", `pcard ${code[1]} ${extra}`);
    face.setAttribute("aria-label", `${RANK_NAME[code[0]] || code[0]} of ${SUIT_NAME[code[1]]}`);
    face.append(el("b", "", code[0] === "T" ? "10" : code[0]), el("i", "", SUIT[code[1]]));
    return face;
  }
  const cardText = (cards) => cards.map((c) => (c[0] === "T" ? "10" : c[0]) + SUIT[c[1]]).join(" ");

  function seatIcon(seat) {
    return el("span", `poker-chip ${seat === "w" ? "p1" : "p2"}`, seat === "w" ? "1" : "2");
  }

  /* Next to the name on each player card: the stack, and the dealer button. */
  function renderSeatExtra(container, S, seat) {
    // Before the game starts, show the whole stack rather than what is left after the first blinds.
    const total = (S.stacks?.[seat] || 0) + (S.status === "lobby" ? S.bets?.[seat] || 0 : 0);
    const stack = el("span", "stack-chip", chips(total));
    stack.setAttribute("aria-label", `${chips(total)} chips`);
    const items = [stack];
    if (S.street !== "over" && S.button === seat) {
      const dealer = el("span", "dealer-chip", "D");
      dealer.setAttribute("aria-label", "dealer button");
      items.unshift(dealer);
    }
    container.replaceChildren(...items);
    container.classList.add("poker-extra");
    container.removeAttribute("aria-label");
  }

  function turnNote(S) {
    if (S.street === "over" || S.status !== "playing") return "";
    if (S.to_call > 0) return `${chips(S.to_call)} to call`;
    return S.street === "preflop" ? "before the flop" : `on the ${S.street}`;
  }

  /* The result of the hand that just ended, shown until the next hand gets going. */
  function resultBanner(S) {
    const last = S.last_hand;
    const started = (S.hand_log || []).some((e) => e.type === "action");
    if (!last || (started && S.street !== "over")) return null;
    const box = el("div", "pt-result");
    const who = last.winners.length === 2
      ? "Split pot"
      : `${short(S, last.winners[0])} wins ${chips(last.won[last.winners[0]])}`;
    box.append(el("strong", "", `Hand ${last.hand}: ${who}`));
    if (last.reason === "fold") box.append(el("span", "", "after a fold"));
    else {
      for (const seat of ["w", "b"]) {
        const row = el("span", "pt-shown");
        row.append(el("em", "", short(S, seat)), ...last.shown[seat].map((c) => card(c, "mini")), el("span", "", last.hands[seat]));
        box.append(row);
      }
    }
    return box;
  }

  function seatArea(S, seat, top, toAct) {
    const area = el("div", `pt-seat ${top ? "top" : "bottom"}${toAct ? " to-act" : ""}`);
    const live = S.street !== "over" && S.status !== "lobby";
    const hole = el("div", "pt-hole");
    const cards = S.hole_cards?.[seat];
    if (live) hole.append(...(cards ? cards.map((c) => card(c)) : [card(null), card(null)]));
    hole.setAttribute("aria-label", cards ? `${short(S, seat)}: ${cardText(cards)}` : `${short(S, seat)}: hidden cards`);
    const side = el("div", "pt-side");
    if (live && S.button === seat) side.append(el("span", "dealer-chip", "D"));
    if (live && S.bets?.[seat] > 0) side.append(el("span", "pt-bet", chips(S.bets[seat])));
    area.append(hole, side);
    return area;
  }

  function createBoard(frame, { onMove } = {}) {
    frame.classList.add("poker");
    const felt = el("div", "poker-felt");
    const actions = el("div", "pt-actions");
    actions.hidden = true;
    frame.replaceChildren(felt, actions);
    // The action bar is rebuilt only when the turn changes, so a half-typed raise survives redraws.
    let S = null, opts = {}, actionsKey = null;

    function drawActions() {
      const live = !!S && S.status === "playing" && !S.game_over && !!opts.canMove?.(S.turn);
      const key = live ? `${S.rev}|${S.turn}` : "";
      if (key === actionsKey) return;
      actionsKey = key;
      actions.hidden = !live;
      if (!live) return actions.replaceChildren();
      const legal = S.legal_moves || [];
      const find = (a) => legal.find((m) => m.action === a);
      const buttons = [];
      const button = (label, move, cls = "") => {
        const b = el("button", cls, label);
        b.type = "button";
        b.onclick = () => onMove?.(move);
        return b;
      };
      if (find("fold")) buttons.push(button("Fold", "fold", "btn-danger"));
      if (find("check")) buttons.push(button("Check", "check"));
      const call = find("call");
      if (call) buttons.push(button(call.amount >= S.stacks[S.turn] ? `Call ${chips(call.amount)} · all in` : `Call ${chips(call.amount)}`, "call"));
      const wager = find("bet") || find("raise");
      const row = el("div", "pt-buttons");
      row.append(...buttons);
      const parts = [row];
      if (wager) {
        const verb = wager.action === "bet" ? "Bet" : "Raise to";
        const sizer = el("div", "pt-sizer");
        const range = el("input");
        range.type = "range";
        const amount = el("input");
        amount.type = "number";
        amount.setAttribute("aria-label", `${verb} amount`);
        for (const input of [range, amount]) {
          input.min = wager.min;
          input.max = wager.max;
          input.step = 1;
          input.value = wager.min;
        }
        range.setAttribute("aria-label", `${verb} amount`);
        const go = el("button", "btn-primary");
        go.type = "button";
        const clamp = (n) => Math.max(wager.min, Math.min(wager.max, Math.round(Number(n) || wager.min)));
        const set = (n) => {
          const v = clamp(n);
          range.value = v;
          amount.value = v;
          go.textContent = v === wager.max ? `All in ${chips(v)}` : `${verb} ${chips(v)}`;
        };
        range.oninput = () => set(range.value);
        amount.onchange = () => set(amount.value);
        amount.onkeydown = (e) => { if (e.key === "Enter") { set(amount.value); go.click(); } };
        go.onclick = () => onMove?.(`${wager.action} ${clamp(amount.value)}`);
        const most = Math.max(S.bets.w, S.bets.b);
        const potAfterCall = S.pot + (S.to_call || 0);
        const presets = el("div", "pt-presets");
        for (const [label, value] of [["Min", wager.min], ["½ pot", most + potAfterCall / 2], ["Pot", most + potAfterCall], ["All in", wager.max]]) {
          const p = el("button", "btn-ghost btn-sm", label);
          p.type = "button";
          p.onclick = () => set(value);
          presets.append(p);
        }
        set(wager.min);
        sizer.append(range, amount, go);
        parts.push(sizer, presets);
      }
      actions.replaceChildren(...parts);
    }

    function draw() {
      const bottom = opts.flipped ? "b" : "w";
      const top = other(bottom);
      const items = [];
      if (S && S.status !== "lobby") {
        const toAct = S.status === "playing" && !S.game_over ? S.turn : null;
        items.push(seatArea(S, top, true, toAct === top));
        const center = el("div", "pt-center");
        const board = el("div", "pt-board");
        // Once the match is over, the last hand's board stays on the table.
        const cards = S.street === "over" ? S.last_hand?.board || [] : S.board || [];
        for (let i = 0; i < 5; i++) board.append(card(cards[i] || "slot"));
        board.setAttribute("aria-label", cards.length ? `Board: ${cardText(cards)}` : "No board cards yet");
        const info = el("div", "pt-info");
        if (S.street !== "over") {
          info.append(el("span", "pt-pot", `Pot ${chips(S.pot)}`));
          info.append(el("span", "pt-level", `Hand ${S.hand_number} · blinds ${chips(S.blinds.small)}/${chips(S.blinds.big)}`));
        }
        center.append(board, info);
        const banner = resultBanner(S);
        if (banner) center.append(banner);
        items.push(center);
        items.push(seatArea(S, bottom, false, toAct === bottom));
      } else {
        items.push(el("div", "pt-waiting", S ? "Cards are dealt when the game starts." : "Loading the table…"));
      }
      felt.replaceChildren(...items);
      felt.setAttribute("aria-label", `${S?.game_name || "Poker"} table`);
      drawActions();
    }

    return {
      render(nextS, nextOpts = {}) {
        S = nextS;
        opts = nextOpts;
        draw();
      },
    };
  }

  /* The hand log: the last hand's result and every event of the current hand. */
  function renderHistory(ol, S) {
    const items = [];
    const line = (text, cls = "") => {
      const li = el("li", `log ${cls}`.trim());
      li.textContent = text;
      items.push(li);
    };
    const describe = (e) => {
      const who = short(S, e.seat);
      if (e.type === "blind") return `${who} posts the ${e.blind} blind, ${chips(e.amount)}`;
      if (e.type === "street") return `${e.street[0].toUpperCase()}${e.street.slice(1)}: ${cardText(e.cards)}`;
      const allIn = e.all_in ? ", all in" : "";
      if (e.action === "fold") return `${who} folds`;
      if (e.action === "check") return `${who} checks`;
      if (e.action === "call") return `${who} calls ${chips(e.amount)}${allIn}`;
      if (e.action === "bet") return `${who} bets ${chips(e.amount)}${allIn}`;
      return `${who} raises to ${chips(e.amount)}${allIn}`;
    };
    const last = S?.last_hand;
    if (last) {
      line(`Hand ${last.hand}`, "log-hand");
      for (const e of last.events || []) line(describe(e), e.type === "street" ? "log-street" : "");
      const who = last.winners.length === 2 ? "Split pot" : `${short(S, last.winners[0])} wins ${chips(last.won[last.winners[0]])}`;
      line(last.reason === "fold" ? `${who}` : `${who}: ${last.hands[last.winners[0]]}`, "log-result");
    }
    if (S && S.street !== "over" && S.status !== "lobby") {
      line(`Hand ${S.hand_number} · blinds ${chips(S.blinds.small)}/${chips(S.blinds.big)}`, "log-hand");
      for (const e of S.hand_log || []) line(describe(e), e.type === "street" ? "log-street" : "");
    }
    if (!items.length) line("No hands played yet.", "empty-moves");
    const nearEnd = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 40;
    ol.replaceChildren(...items);
    if (nearEnd) ol.scrollTop = ol.scrollHeight;
  }

  const ACTION_CUE = { fold: "fold", check: "knock", call: "chips", bet: "chips", raise: "chips" };

  /* In table order: the actions, the community cards, the pot, the next deal, and what a bot already
   * did in the new hand. */
  function sounds(prev, next) {
    const cues = [];
    let at = 0;
    const add = (cue, length) => {
      cues.push([cue, at]);
      at += length;
    };
    // History entries read "P1 raise 40".
    const act = (entries) => entries.forEach((entry) => add(ACTION_CUE[entry.split(" ")[1]], 0.35));
    const played = next.history.slice(prev.ply);
    const ended = (S) => S.last_hand?.hand || 0;
    const handOver = ended(next) > ended(prev);
    const inNewHand = handOver ? next.hand_log.filter((e) => e.type === "action").length : 0;
    const split = Math.max(0, played.length - inNewHand);
    act(played.slice(0, split).slice(-3));
    const board = handOver ? next.last_hand.board : next.board;
    for (let i = prev.board.length; i < board.length; i++) add("card", 0.13);
    if (!handOver) return cues;
    at += 0.15;
    add("pot", 0.6);
    if (next.street !== "over") for (let i = 0; i < 4; i++) add("card", 0.11);
    act(played.slice(split));
    return cues;
  }

  Arena.registerGame({
    id: "poker",
    name: "Poker",
    aspect: 1.2,
    historyLabel: "Hand log",
    createBoard,
    seatIcon,
    renderSeatExtra,
    renderHistory,
    turnNote,
    sounds,
  });
})();
