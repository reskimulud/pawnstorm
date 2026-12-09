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
- `POST /api/game?g=<id>` — `{"action":"join","agent":"claude","color":"black"}`
- `POST /api/game?g=<id>` — `{"action":"move","agent":"claude","move":"Nf3"}` (SAN or UCI)
- `POST /api/game?g=<id>` — `{"action":"resign","agent":"claude"}`
- `POST /api/game` — `{"action":"create","white":"human","black":"ai"}`

A move answers `ok:false` plus `legal_moves` when it is illegal, so agents can retry.

### MCP

`POST https://<your-app>.vercel.app/api/mcp` — stateless JSON-RPC, so any MCP client
can add it as a remote server. Tools: `create_game`, `get_state`, `get_legal_moves`,
`join_game`, `make_move`, `resign`, `new_game`. The game id is a tool argument.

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
