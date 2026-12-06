# Map overlays

Overlays are extra point layers drawn over the spot map, such as EV chargers. Every overlay is built the same way, so a new data source or a new layer is a small, local change.

## How it fits together

```
backend (daily)                 map Worker (per tile, edge-cached)          browser / MCP
---------------                 ----------------------------------          -------------
snapshot ingesters ──► R2 ──►   snapshot source ┐
                                live API source ┴─► merge + dedupe ─► tile ─► map layer + detail card
                                                                           └► find_ev_chargers
```

- **Common shape.** Every source returns `OverlayFeature` (`shared/overlays.ts`): `id` (`<source>:<native id>`), `source`, `lat`, `lng`, `title`, `url` (exact pin or record page, or null), `updated` (YYYY-MM-DD), `country`, and free-form `props`.
- **Tiles.** The map asks for `GET /api/overlays/{layer}/tiles/{z}/{x}/{y}` from the layer's minimum zoom up. The Worker fetches every source of the layer in parallel (over the tile plus a small margin), merges, clips to the tile and keeps the result in the Cloudflare Cache API. Nothing is written to D1 or KV.
- **Merging.** Sources are listed in priority order. A feature from a later source within `radiusM`, or within `nameRadiusM` when a name or operator word matches, is the same place: it is dropped and linked from the kept feature's `also`, filling any missing props. If a source is `authoritativeFor` a country and answered, features from other sources in that country that it does not list get the layer's `missingFlag`.
- **Snapshots.** Big, slow or rate-limited sources are ingested by the backend on a schedule and published to R2 as `overlays/<source>/manifest.json` plus one JSON array per zoom-8 tile. The manifest is written last. Chunks that disappear are emptied, so R2 holds a bounded set. A failed or empty download keeps the previous snapshot.
- **Client.** `installOverlayLayer` (SDK) draws a layer with an `OverlayStyle` and reports clicks. The app opens the feature in the same detail card as spots with `renderOverlayDetail` and a per-layer presenter.

## EV chargers

| | |
|---|---|
| Layer | `ev-chargers`, from zoom 11, public Type 2 only |
| Sources | `es-official-chargers` (Spain's register: DGT NAP DATEX II, MITECO data, daily snapshot, authoritative for ES), then `ocm` (Open Charge Map, live) |
| Dedupe | 50 m, or 200 m with a shared name/operator word |
| Flag | `not-in-register`: Open Charge Map only, in Spain. Drawn as an amber bolt; the card says so and shows the last verified date |
| Links | Google Maps and Waze at the exact point; Open Charge Map pin (`map.openchargemap.io/?id=`). The register has no public per-charger page |

## Adding a source

**Live API** (fast, queryable by bbox):

1. Add `src/overlays/sources/<name>.ts` exporting an `OverlaySource`: `{ id, fetch(bbox, env) }` that returns `{ features, capped? }` in the common shape. Put the exact pin URL in `url`.
2. Add it to the layer's `sources` in `src/overlays/layers.ts`, in priority order. Bump the layer `version` so cached tiles refresh.

**Daily snapshot** (a big file or a slow API):

1. Add `backend/internal/overlays/<name>.go` with a type implementing `Ingester` (`Name`, `MaxAge`, `Fetch`) that returns `[]Feature` in the common shape, and add it to `Registry`.
2. Add `snapshotSource("<name>")` to the layer's `sources` in `src/overlays/layers.ts`.

## Adding a layer

1. Add its client settings to `OVERLAY_LAYERS` in `shared/overlays.ts` (min zoom, tile zoom cap, attribution).
2. Add its sources and merge rules to `src/overlays/layers.ts`.
3. Write an `OverlayStyle` in the SDK and a presenter in the app, then call `installOverlayLayer`.
