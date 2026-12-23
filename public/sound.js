/* Sound effects for the play and watch pages. Every sound is synthesized with Web Audio, so there
 * are no audio files to download. Loaded after arena.js and before the page script.
 *
 * The page calls Sfx.follow(state, game, { mine }) on every render. The start and end of a game and
 * draw offers sound the same everywhere; a move sounds the way its game says, through an optional
 *   sounds(prev, next)  ->  [[cue, delaySeconds, arg], ...]
 * on the renderer passed to Arena.registerGame. prev and next can be several moves apart (a bot
 * answers in the same response), or no moves apart (a player card changed). cue is a key of CUES. */
(function () {
  const KEY = "pawnstorm:sound";
  const VOLUME = 0.5;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;

  let ctx = null, out = null, noiseBuffer = null;
  let enabled = true;
  try { enabled = localStorage.getItem(KEY) !== "off"; } catch (e) {}

  /* ---------- Voices ---------- */

  function envelope(at, gain, dur) {
    const node = ctx.createGain();
    node.gain.setValueAtTime(0.0001, at);
    node.gain.exponentialRampToValueAtTime(gain, at + 0.004);
    node.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    node.connect(out);
    return node;
  }

  /* A pitched voice, gliding from freq to `to`. */
  function tone(at, freq, dur, gain, { type = "sine", to = freq } = {}) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    osc.frequency.exponentialRampToValueAtTime(to, at + dur);
    osc.connect(envelope(at, gain, dur));
    osc.start(at);
    osc.stop(at + dur + 0.02);
  }

  /* A burst of filtered noise: clicks, paper, water, explosions. */
  function noise(at, freq, dur, gain, { type = "bandpass", q = 1, to = freq } = {}) {
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    src.buffer = noiseBuffer;
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, at);
    filter.frequency.exponentialRampToValueAtTime(to, at + dur);
    src.connect(filter).connect(envelope(at, gain, dur));
    src.start(at, Math.random() * 0.5);
    src.stop(at + dur + 0.02);
  }

  const notes = (at, freqs, step, dur, gain, options) =>
    freqs.forEach((freq, i) => tone(at + i * step, freq, dur, gain, options));

  const wood = (at, freq, gain) => {
    tone(at, freq, 0.09, gain, { type: "triangle", to: freq * 0.6 });
    noise(at, freq * 5, 0.03, gain * 0.7);
  };
  const chip = (at, gain = 0.16) => {
    const freq = 3400 + Math.random() * 900;
    tone(at, freq, 0.05, gain, { type: "triangle" });
    noise(at, 5200, 0.025, gain, { q: 2 });
  };
  const card = (at) => noise(at, 2200, 0.09, 1.1, { q: 0.8, to: 5200 });

  /* ---------- Cues: (time, arg) => void ---------- */

  const CUES = {
    // Any game
    start: (t) => notes(t, [392, 523.25, 659.25], 0.1, 0.28, 0.2, { type: "triangle" }),
    win: (t) => {
      notes(t, [523.25, 659.25, 783.99, 1046.5], 0.12, 0.35, 0.22, { type: "triangle" });
      notes(t + 0.48, [523.25, 659.25, 783.99], 0, 0.7, 0.1);
    },
    lose: (t) => notes(t, [392, 349.23, 293.66, 220], 0.17, 0.42, 0.2, { type: "triangle" }),
    draw: (t) => notes(t, [440, 440, 392], 0.16, 0.32, 0.18, { type: "triangle" }),
    notify: (t) => notes(t, [659.25, 880], 0.11, 0.24, 0.18),
    error: (t) => notes(t, [196, 156], 0.09, 0.13, 0.12, { type: "square" }),

    // Chess
    move: (t) => wood(t, 230, 0.5),
    capture: (t) => {
      wood(t, 310, 0.45);
      wood(t + 0.06, 170, 0.6);
    },
    castle: (t) => {
      wood(t, 230, 0.45);
      wood(t + 0.15, 200, 0.5);
    },
    promote: (t) => notes(t, [523.25, 783.99, 1046.5], 0.07, 0.25, 0.16),
    check: (t) => notes(t, [880, 698.46], 0.09, 0.18, 0.16, { type: "triangle" }),

    // Poker
    card,
    chips: (t) => [0, 0.05, 0.09, 0.15].forEach((d) => chip(t + d)),
    pot: (t) => {
      for (let i = 0; i < 9; i++) chip(t + i * 0.045, 0.13);
    },
    knock: (t) => {
      wood(t, 150, 0.5);
      wood(t + 0.13, 150, 0.45);
    },
    fold: (t) => noise(t, 3200, 0.2, 1, { q: 0.7, to: 900 }),

    // Ultimate Tic-Tac-Toe: X is two pen strokes, O is one round one.
    markX: (t) => {
      noise(t, 1900, 0.08, 1.4, { q: 2, to: 3000 });
      noise(t + 0.11, 2500, 0.08, 1.4, { q: 2, to: 1500 });
    },
    markO: (t) => {
      noise(t, 1300, 0.2, 1.4, { q: 2, to: 2500 });
      tone(t, 420, 0.18, 0.14, { to: 560 });
    },
    line: (t) => notes(t, [587.33, 739.99, 880], 0.07, 0.24, 0.17, { type: "triangle" }),

    // Battleship: the shell flies for SHELL seconds, then lands.
    place: (t) => {
      tone(t, 130, 0.22, 0.5, { type: "triangle", to: 70 });
      noise(t, 700, 0.16, 0.8, { to: 300 });
    },
    shell: (t) => tone(t, 1500, 0.3, 0.12, { to: 500 }),
    splash: (t) => {
      noise(t, 900, 0.45, 1.3, { q: 0.7, to: 2600 });
      tone(t, 300, 0.16, 0.14, { to: 700 });
    },
    hit: (t) => {
      noise(t, 1400, 0.5, 2, { type: "lowpass", to: 90 });
      tone(t, 130, 0.4, 0.55, { to: 38 });
    },
    sunk: (t) => {
      noise(t, 1000, 1.1, 1.8, { type: "lowpass", to: 60 });
      tone(t + 0.1, 240, 1, 0.2, { type: "sawtooth", to: 48 });
    },

    // Connect Four: arg is how many rows the disc falls.
    drop: (t, rows = 6) => {
      const land = t + 0.05 + 0.13 * Math.sqrt(rows);
      noise(t, 2600, land - t, 0.07, { to: 1400 });
      wood(land, 420, 0.5);
      wood(land + 0.09, 460, 0.2);
      wood(land + 0.15, 480, 0.09);
    },

    // Congklak: arg is how many seeds are sown.
    sow: (t, seeds = 7) => {
      for (let i = 0; i < seeds; i++) wood(t + i * SEED_GAP, 520 + Math.random() * 160, 0.28);
    },
    store: (t) => notes(t, [698.46, 932.33], 0.06, 0.2, 0.15, { type: "triangle" }),
    scoop: (t) => {
      for (let i = 0; i < 7; i++) wood(t + i * 0.032, 420 + i * 60, 0.25);
      notes(t + 0.22, [698.46, 932.33, 1174.66], 0.06, 0.22, 0.15, { type: "triangle" });
    },
  };
  const SEED_GAP = 0.07;

  /* ---------- Playback ---------- */

  /* Browsers may keep audio off until the visitor interacts with the page, so this runs on load and
   * again on every interaction until the audio is running. */
  function unlock() {
    if (!enabled || !AudioCtx) return;
    if (!ctx) {
      ctx = new AudioCtx();
      ctx.onstatechange = () => sync();
      out = ctx.createGain();
      out.gain.value = VOLUME;
      const limiter = ctx.createDynamicsCompressor();
      out.connect(limiter).connect(ctx.destination);
      noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    if (ctx.state !== "running") ctx.resume().catch(() => {});
  }
  for (const type of ["pointerdown", "pointerup", "keydown", "click"]) {
    // The sound button handles its own press: unlocking first would make that press a "turn off".
    document.addEventListener(type, (e) => {
      if (!e.target.closest?.("#sound")) unlock();
    }, { capture: true, passive: true });
  }

  /* Dropped, not queued, while audio is off or locked: a late sound would match nothing on screen. */
  function play(cues) {
    if (!enabled || !ctx || ctx.state !== "running" || document.hidden) return;
    for (const [cue, delay = 0, arg] of cues) CUES[cue](ctx.currentTime + 0.01 + delay, arg);
  }

  /* ---------- From state changes to cues ---------- */

  /* The state carries the result as text only: "Checkmate. White wins.", "X wins the match.",
   * "Player 1 connects four and wins.", "Draw by stalemate." */
  function winnerOf(S) {
    const text = S.result || "";
    if (text.startsWith("Draw")) return null;
    return ["w", "b"].find((seat) => {
      const name = Arena.seatName(S, seat);
      return text.split(". ").some((part) => part.startsWith(`${name} `) && /\bwins\b/.test(part));
    }) || null;
  }

  /* Whoever plays one seat here hears their own result; spectators and shared devices hear a win. */
  function endCue(S, mine) {
    const winner = winnerOf(S);
    if (!winner) return "draw";
    return mine(winner) || !mine(winner === "w" ? "b" : "w") ? "win" : "lose";
  }

  function cuesFor(prev, next, game, mine = () => false) {
    // First state, or a step back in a replay.
    if (!prev || !next || prev === next || next.rev < prev.rev) return [];
    const playing = next.status === "playing" && !next.game_over;
    const restarted = next.ply < prev.ply || (prev.game_over && !next.game_over);
    if (playing && (prev.status === "lobby" || restarted)) return [["start"]];
    if (restarted) return [];
    const cues = playing || next.game_over ? game?.sounds?.(prev, next) || [] : [];
    if (next.game_over && !prev.game_over) {
      const last = Math.max(0, ...cues.map(([, delay = 0]) => delay));
      cues.push([endCue(next, mine), cues.length ? last + 0.5 : 0]);
    }
    if (next.draw_offer && !prev.draw_offer && mine(next.draw_offer.to)) cues.push(["notify"]);
    const joined = ["w", "b"].some((seat) => prev.seats[seat].open && !next.seats[seat].open && !mine(seat));
    if (joined) cues.push(["notify"]);
    return cues;
  }

  let current = null;
  function follow(S, game, { mine } = {}) {
    if (S === current) return;
    const prev = current;
    current = S;
    play(cuesFor(prev, S, game, mine));
  }

  /* ---------- The on/off button in the app bar ---------- */

  /* It shows what can be heard, not just the setting: while the browser still blocks audio it reads
   * as off, and pressing it turns sound on. */
  const button = document.getElementById("sound");
  const audible = () => enabled && ctx?.state === "running";
  function sync() {
    if (!button) return;
    const on = audible();
    button.setAttribute("aria-pressed", String(on));
    button.classList.toggle("blocked", enabled && !on);
    button.title = on ? "Sound is on" : enabled ? "Your browser is blocking sound. Click to turn it on." : "Sound is off";
  }
  if (button) {
    button.hidden = !AudioCtx;
    button.addEventListener("click", async () => {
      enabled = !audible();
      try { localStorage.setItem(KEY, enabled ? "on" : "off"); } catch (e) {}
      if (enabled) {
        unlock();
        await ctx?.resume().catch(() => {});
        play([["notify"]]);
      } else {
        await ctx?.suspend();
      }
      sync();
    });
  }

  // Many browsers allow audio right away on a site the visitor already uses, so try before any click.
  unlock();
  // A context that is allowed needs a moment to start; do not flash the blocked state meanwhile.
  setTimeout(sync, 400);

  window.Sfx = { follow, play, cuesFor, CUES, SEED_GAP };
})();
