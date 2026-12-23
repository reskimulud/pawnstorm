/* Shared by the play and watch pages: the board renderer registry, player cards, clocks, the move
 * list, board sizing and copy buttons. Nothing here knows the rules of a game.
 *
 * A board renderer lives in public/games/<game_type>.js, is loaded by play.html and watch.html,
 * and calls Arena.registerGame({...}) with:
 *   id, name                  "chess", "Chess" (the server's game_type)
 *   aspect                    board width / height, for sizing (1 for a square board)
 *   recordLabel               name of the downloadable record ("PGN"), or omit if there is none
 *   createBoard(frame, { onMove })  draws into the .board-frame element and returns
 *                             { render(state, { flipped, canMove(seat) }) }; onMove(move) plays a move
 *   seatIcon(seat)            element that marks a seat ("w" | "b") on its player card
 * Optional:
 *   renderSeatExtra(el, state, seat)  fill the slot on a player card (chess: captured pieces,
 *                             poker: chip stack and dealer button)
 *   renderHistory(ol, state)  draw the move list your own way (poker: a hand log)
 *   historyLabel              title of the move list ("Hand log"; default "Moves")
 *   turnNote(state)           a few words about the position ("in check", "40 to call")
 *   sounds(prev, next)        the sound cues for what happened between two states (see sound.js)
 */
(function () {
  const games = new Map();
  const DEFAULT_GAME = "chess";
  const $ = (id) => document.getElementById(id);

  const registerGame = (game) => games.set(game.id, game);
  const gameFor = (S) => games.get(S?.game_type || DEFAULT_GAME) || null;
  const isState = (out) => !!out && typeof out.rev === "number" && !!out.seats;
  const seatName = (S, seat) => S?.seat_names?.[seat] || { w: "White", b: "Black" }[seat];

  function formatClock(ms) {
    const safe = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
  }

  /* anchor: Date.now() when S arrived, so the running clock counts down between updates. */
  function renderClocks(S, anchor) {
    for (const seat of ["w", "b"]) {
      const el = $(`clock-${seat}`);
      if (!el) continue;
      if (!S?.clock) {
        el.textContent = "∞";
        el.classList.remove("active");
        continue;
      }
      const running = S.clock.running && S.turn === seat;
      const left = S.clock[`${seat}_ms`] - (running ? Date.now() - anchor : 0);
      el.textContent = formatClock(left);
      el.classList.toggle("active", running);
      el.classList.toggle("low", running && left < 20000);
    }
  }

  /* describe(seat, seatState) -> { name, meta } for each player card. */
  function renderPlayers(S, game, describe) {
    const live = !!S && S.status === "playing" && !S.game_over;
    for (const seat of ["w", "b"]) {
      const card = $(`pc-${seat}`);
      if (!card) continue;
      const info = S ? S.seats[seat] : null;
      const { name, meta } = describe(seat, info);
      $(`name-${seat}`).textContent = name;
      $(`meta-${seat}`).textContent = meta;
      card.setAttribute("aria-label", `${seatName(S, seat)}: ${name}`);
      card.classList.toggle("open", !!info?.open);
      card.classList.toggle("to-move", live && S.turn === seat);
      const icon = $(`seat-${seat}`);
      if (game && icon.dataset.game !== game.id) {
        icon.dataset.game = game.id;
        icon.replaceChildren(game.seatIcon(seat));
      }
      const extra = $(`cap-${seat}`);
      if (game?.renderSeatExtra && S) game.renderSeatExtra(extra, S, seat);
      else extra.replaceChildren();
    }
  }

  /* Numbered pairs of moves, each followed by its spectator comment if it has one, unless the game
   * draws its own history. */
  function renderMoves(ol, S, game) {
    const title = $("moves-title");
    if (title) title.textContent = game?.historyLabel || "Moves";
    if (game?.renderHistory) return game.renderHistory(ol, S);
    const history = S ? S.history : [];
    const nearEnd = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 40;
    const items = [];
    const comment = (ply) => {
      if (!S.comments?.[ply]) return;
      const li = document.createElement("li");
      li.className = "comment";
      li.textContent = S.comments[ply];
      items.push(li);
    };
    for (let i = 0; i < history.length; i += 2) {
      const li = document.createElement("li");
      const num = document.createElement("span");
      num.className = "move-no";
      num.textContent = `${i / 2 + 1}.`;
      const first = document.createElement("span");
      first.textContent = history[i];
      const second = document.createElement("span");
      second.textContent = history[i + 1] || "";
      if (i + 1 === history.length - 1) second.className = "latest";
      else if (i === history.length - 1) first.className = "latest";
      li.append(num, first, second);
      items.push(li);
      comment(i);
      comment(i + 1);
    }
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "empty-moves";
      li.textContent = "No moves yet.";
      items.push(li);
    }
    ol.replaceChildren(...items);
    if (nearEnd) ol.scrollTop = ol.scrollHeight;
  }

  /* Start a game's board on a clean frame (a renderer adds its own classes and children). */
  function mountBoard(game, options) {
    const frame = $("board-frame");
    frame.className = "board-frame";
    frame.replaceChildren();
    frame.style.width = "";
    fitBoard(game?.aspect || 1);
    return game ? game.createBoard(frame, options) : null;
  }

  /* The flipped layout puts the second seat ("b") at the bottom, next to its side of the board. */
  function placeSeats(flipped) {
    $("board-area").classList.toggle("flipped", flipped);
  }

  /* From lg up the page fits the screen: size the board to the stage it sits in and give the player
   * cards the same width. Below that the board simply fills its column (capped in CSS). */
  const FIT = window.matchMedia("(min-width:1024px) and (min-height:600px)");
  let aspect = 1;
  let fitPending = false;
  function fitBoard(nextAspect) {
    if (nextAspect) aspect = nextAspect;
    if (fitPending) return;
    fitPending = true;
    requestAnimationFrame(() => {
      fitPending = false;
      const area = $("board-area");
      const stage = area?.querySelector(".board-stage");
      const frame = $("board-frame");
      if (!stage || !frame) return;
      if (!FIT.matches) {
        frame.style.width = "";
        area.style.removeProperty("--board-w");
        return;
      }
      const width = Math.max(240, Math.floor(Math.min(stage.clientWidth, stage.clientHeight * aspect)));
      if (frame.style.width !== `${width}px`) frame.style.width = `${width}px`;
      area.style.setProperty("--board-w", `${width}px`);
    });
  }
  window.addEventListener("resize", () => fitBoard());
  FIT.addEventListener("change", () => fitBoard());

  /* Copy text and say so on the button itself; returns whether the clipboard took it. */
  async function copyText(text, button, done = "Copied") {
    const label = button.querySelector(".label") || button;
    const original = label.dataset.label || label.textContent;
    label.dataset.label = original;
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      ok = false;
    }
    label.textContent = ok ? done : "Copy failed";
    button.classList.toggle("copied", ok);
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(() => {
      label.textContent = original;
      button.classList.remove("copied");
    }, 1800);
    return ok;
  }

  /* Resolves the next time this tab comes to the front. */
  const tabReturn = () => new Promise((resolve) => {
    const check = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", check);
      resolve();
    };
    document.addEventListener("visibilitychange", check);
  });
  /* Resolves at once in a visible tab, so a hidden one stops polling. */
  const tabVisible = () => (document.hidden ? tabReturn() : Promise.resolve());

  window.Arena = {
    $, registerGame, gameFor, isState, seatName, formatClock,
    renderClocks, renderPlayers, renderMoves, placeSeats, fitBoard, copyText, mountBoard,
    tabReturn, tabVisible,
  };
})();
