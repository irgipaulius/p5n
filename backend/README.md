# p5n

Host SQLite, rate-limited spiral scrape, and PMTiles bake. The website stays at `park5night.hyperreader.eu` (the existing map Worker and R2 tiles). This CoGS app is the API.

Scraper is off until `POST /api/scrape {"enabled":true}`. It walks out from Murcia by ground distance. The next query sits short of the furthest pin ahead when that page is all new, and a little further when some of those pins were already stored. Neighborhoods that already have stored pins, and open water, are skipped. A deploy applies migration `00005`, which puts the cursor back at Murcia once. Changing delay or step bounds does not reset it again.

## Import the old database once

The sqlite file is not in git. On the dev machine it is `park5night/exports/p5n.sqlite`. Copy it to the server, then:

```bash
cd backend
cp .env.example .env
go run ./cmd/app import -env .env -source /path/to/p5n.sqlite
```

`serve` imports automatically when the new database is empty and `COGS_SEED_SQLITE` is set.

## Run

```bash
go run ./cmd/app serve -env .env
```

| Route | |
|---|---|
| `GET /api/places/{id}` | one place |
| `GET /api/places?west&south&east&north&type&limit` | viewport |
| `GET /api/tiles/viewport-pins?west&south&east&north&limit` | map pins `{id,lat,lng,t}` (the map Worker proxies this) |
| `GET /api/stats` | count, cursor, policy |
| `POST /api/scrape` | enable or retune without rewinding |
| `POST /api/tiles/bake` | geojsonseq, tippecanoe, R2 manifest |

The host bakes PMTiles and uploads them to R2 about six hours after the place count changes. That needs `tippecanoe` on PATH and `COGS_R2_*` in `.env` (bucket `p5n-tiles`). The map Worker only reads that file. `POST /api/tiles/bake` still starts one immediately.

Place detail, search, and facility filters are served by this API. Re-run `import` once so photos, reviews, and facility bits are copied from the old sqlite. The first import only copied the pin locations.

## Deploy

Port **18790**. API: `p5n-api.hyperreader.eu`. `p5n.hyperreader.eu` is only a status page.

The map at `park5night.hyperreader.eu` is the Worker at the repo root. It proxies `GET /api/tiles/viewport-pins` (zoom 10+) to this app via `COGS_API_URL` and falls back to the R2 tiles if this app is down. The response header `x-p5n-source` is `cogs` or `r2`.

`cogs.app.toml` is at the repository root (`deploy_mode = "pull"`, `root_directory = "backend"`). Workers Builds runs `npm run build` and `npx wrangler deploy` in `backend/` for worker `cogs-p5n`. A push to `main` redeploys both Workers and, through CoGS, this backend.

Install on the CoGS host: dashboard **Add app** → `irgipaulius/p5n`, or `cogs add irgipaulius/p5n --mode pull --zone hyperreader.eu --page p5n`.

The database is `data/p5n.db` in the app checkout. It was seeded once from the D1 dump in R2 (`p5n-exports/exports/p5n-full.sql.gz`, loaded into sqlite and passed to `import -source`).
