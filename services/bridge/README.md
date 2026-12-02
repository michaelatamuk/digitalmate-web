# Web bridge

Standalone production server for the built PWA and the optional bridge APIs.

```bash
npm run build
npm run start
```

Environment:

```text
PORT=4173
HOST=0.0.0.0
ORBIT_GATEWAY_URL=wss://gateway.example.com/orbit/ws?binding_id=default
ORBIT_TOKEN_FILE=/run/secrets/orbit-token   # preferred
# ORBIT_TOKEN=...                          # temporary local testing only
DAILY_GAME_DATA_DIR=/var/lib/digitalmate/daily-game   # default ./.data/daily-game, one JSON per day, 90 days kept
ORBIT_ALLOWED_ORIGINS=https://localhost  # also enables CORS for the Android app on the game routes
DAILY_GAME_TALLY_URL=https://tally.example   # optional: share one leaderboard with DigitalMate HarmonyOS players
DAILY_GAME_TALLY_TOKEN=...                   # required with the URL, at least 32 characters
DAILY_GAME_MAX_NEW_PLAYERS_PER_NETWORK=50    # new players one IPv4 address or IPv6 /64 may add per day; 0 = off
DAILY_GAME_TRUST_PROXY=1                     # only behind your own proxy: use the last X-Forwarded-For hop
```

Game of the day leaderboard:

- this bridge stays the judge for web and Android players: it checks the answer and times the solve itself
- with `DAILY_GAME_TALLY_URL` set, each finished result is reported to DigitalMate's shared tally
  (`python -m server.daily_game.main`, DigitalMate `daily-game-v1` DG-C4) under a SHA-256 key of the
  anonymous player id, and the tally's statistics are shown, labelled "every DigitalMate player"
- while the tally cannot be reached, this bridge's own statistics are shown, labelled "this server only",
  and the result is reported the next time the player opens the game
- the per-network cap stores salted, per-day hashes (`network-salt` in the data directory), never
  addresses, and drops them two days later. Mobile carriers share addresses, so keep the cap generous

Endpoints:

```text
GET  /api/rss?url=…       RSS/Atom/RDF proxy with SSRF, timeout and size guards
GET  /api/daily-game/today?player=…  today's 24 game, your result and, once you finished, everyone's
POST /api/daily-game/start           {playerId, puzzleId}: records your server-side start time
POST /api/daily-game/result          {playerId, puzzleId, expression | gaveUp}: checked, first result is final
GET  /api/orbit/health    bridge status, room id and delegated token source
POST /api/orbit/turn      SSE chat turn through the Orbit WSS gateway
GET  /api/orbit/snapshot  last room snapshot stored for this session
POST /api/orbit/reset     clear the bridge session
```

Security model:

- no interactive login; the bridge uses a **delegated bearer token** supplied on the server
- tokens are never returned to the browser or logged
- cross-origin POST requests with a mismatched `Origin` are rejected
- session cookie is HttpOnly and SameSite=Lax
- request bodies are size-limited; upstream requests have timeouts

The server is implemented in `services/bridge/index.ts`, reusing the same
`server/rss.ts` and `server/orbit.ts` handlers as the Vite dev/preview middleware.
