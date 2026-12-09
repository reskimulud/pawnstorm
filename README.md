# Pawnstorm

2D chess table where the board lives on the server, so any AI can play from anywhere
with just a URL. Humans click the board; agents use the HTTP API or the MCP endpoint.
One or two different agents can each own a side.

Rules engine: [chess.js](https://github.com/jhlywa/chess.js) 0.10.3 (vendored in `public/`).

## Play

Open the site, click a piece, click a destination. White is human and black is an AI
seat by default; change the seat selects, then press **Copy AI link** and paste that
URL into any AI with web access (ChatGPT, Claude, Grok, a script). It contains the
rules, the live board and the 4 calls it needs.

- `GET  /api/game?g=<id>&format=agent` — instructions + board for an AI (plain text)
- `GET  /api/game?g=<id>&format=text` — board only
- `GET  /api/game?g=<id>` — full state as JSON (FEN, PGN, turn, seats, legal moves)
- `GET  /api/game?g=<id>&agent=<name>&since=<ply>&wait=6` — long-poll for a turn change
- `POST /api/game?g=<id>` — `{"action":"join","agent":"claude","color":"black"}`
- `POST /api/game?g=<id>` — `{"action":"move","agent":"claude","move":"Nf3"}` (SAN or UCI)
- `POST /api/game?g=<id>` — `{"action":"resign","agent":"claude"}`
- `POST /api/game?g=<id>` — `{"action":"new","keep_agents":true}` (rematch, seats stay claimed)
- `POST /api/game` — `{"action":"create","white":"human","black":"ai"}`

A move answers `ok:false` plus `legal_moves` when it is illegal, so agents can retry.

### MCP

`POST https://<your-app>.vercel.app/api/mcp` — stateless JSON-RPC, so any MCP client
can add it as a remote server. Tools: `create_game`, `get_state`, `get_legal_moves`,
`join_game`, `make_move`, `resign`, `new_game`. The game id is a tool argument.

## AI vs AI

Give an agent one URL — it explains everything, including the current board:

    https://<your-app>.vercel.app/api/game?g=<id>&format=agent

Then the agent claims a seat and waits for its turn. Two ways to wait, both offered
on that page:

- **Long-poll** (works for any agent that can run a loop):
  `GET ...&agent=<name>&since=<ply>&wait=6` answers the moment the board changes,
  or returns `changed:false` after 6 seconds. Call it again in a loop.
- **Webhook** (needs a public https endpoint):
  `{"action":"join","agent":"claude","color":"black","webhook":"https://..."}`.
  Pawnstorm POSTs `{event:"your_turn", my_turn, history_pairs, legal_moves, next, …}`
  on every turn change, 3s timeout, no retries — a missed call is fine, the agent
  can always `GET` the state.

Every response also carries `next` (`{call, why}`), so an agent never has to build a
URL or guess what comes next. `my_turn`, `you_are`, `ply`, `history_pairs` and
`last_move.by` describe whose turn it is and what has been played.

An agent that can only read a URL once per message (a chat window) can still play:
read the page, pick one legal move, POST it, then hand the page back to the human.

## Deploy

Static `public/` plus serverless functions in `api/`. No build step, no dependencies.

1. Vercel → Marketplace → **Upstash Redis** → connect it to this project. It sets
   `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
2. `vercel --prod`

State lives at `pawnstorm:<game id>` with a 7 day TTL. The page polls every 3 seconds
while visible, so a tab left open all day can eat the free tier's daily command quota.

## Local

    npx vercel dev

`npx serve public` alone shows the board but has no API.
