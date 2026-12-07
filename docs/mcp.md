# p5n MCP server

The map Worker serves a read-only [Model Context Protocol](https://modelcontextprotocol.io) server at `/mcp`. Agents can use it to find places to park or sleep with a motorhome, campervan or car, read their details and reviews, find Type 2 EV chargers nearby, and hand the user links that open each spot on the map.

- **Endpoint:** `https://your-p5n-domain/mcp`
- **Transport:** Streamable HTTP, stateless, JSON responses (`POST` only; `GET` returns 405 because there is no server-initiated stream).
- **Protocol versions:** `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`.
- **Auth:** `Authorization: Bearer <token>`. Clients that cannot send headers may append `?key=<token>` instead. Anything else gets `401`.
- **Tools:** `search_spots`, `get_spot`, `find_ev_chargers`, `geocode`, `list_filters`. All are read-only.

## Setup (server owner)

Generate a long random token and store it as a Worker secret. Never put it in `wrangler.toml` or git.

```bash
openssl rand -base64 36 | tr -d '\n/+=' > p5n-mcp-token && chmod 600 p5n-mcp-token
npx wrangler secret put P5N_MCP_TOKEN < p5n-mcp-token
```

If the secret is missing, `/mcp` refuses every request. To rotate the token, put a new secret and update your clients.

`find_ev_chargers` reads the same EV overlay layer as the map (see [overlays.md](overlays.md)). It needs the `OCM_API_KEY` secret (a free [Open Charge Map](https://openchargemap.org/site/develop/api) key); Spain's official register comes from the backend's daily snapshot in R2.

## Connecting a client

Replace `https://your-p5n-domain` and `YOUR_TOKEN`.

**Claude Code**

```bash
claude mcp add --transport http p5n https://your-p5n-domain/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "p5n": {
      "url": "https://your-p5n-domain/mcp",
      "headers": { "Authorization": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**Claude Desktop** (`claude_desktop_config.json`, through the `mcp-remote` bridge)

```json
{
  "mcpServers": {
    "p5n": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://your-p5n-domain/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer YOUR_TOKEN" }
    }
  }
}
```

**Web connectors that only take a URL** (no custom headers): use `https://your-p5n-domain/mcp?key=YOUR_TOKEN`. Treat that URL like a password.

**Any MCP SDK** (TypeScript example)

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const transport = new StreamableHTTPClientTransport(new URL("https://your-p5n-domain/mcp"), {
  requestInit: { headers: { Authorization: "Bearer YOUR_TOKEN" } },
});
const client = new Client({ name: "my-agent", version: "1.0.0" });
await client.connect(transport);
const res = await client.callTool({ name: "search_spots", arguments: { lat: 36.013, lng: -5.605, radius_km: 20, types: ["nature"] } });
console.log(JSON.parse(res.content[0].text));
```

**Raw HTTP**

```bash
curl -s https://your-p5n-domain/mcp \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"geocode","arguments":{"query":"Tarifa, Spain"}}}'
```

## Recommended agent workflow

1. **Resolve the place.** If the user names a place, call `geocode` and take the best match's `lat`/`lng`. Skip this if you already have coordinates.
2. **Search.** Call `search_spots` with `lat`, `lng`, `radius_km` and the user's filters (`types`, `amenities`, `min_rating`, `keyword`). Start with 10–25 km. If nothing comes back, widen the radius or drop a filter.
3. **Read the best few.** Call `get_spot` with `ids` (up to 10 at once) to read descriptions, prices, height limits, opening periods and recent reviews. Reviews are in many languages, so summarize them for the user.
4. **Chargers (optional).** Call `find_ev_chargers` at a chosen spot's `lat`/`lng`.
5. **Answer with links.** For every spot you recommend, give the user its `url` (opens the spot on the map) and `maps_url` (Google Maps). Never invent spots, details or links.

## Tools

Every tool returns one text item that holds compact JSON. Bad arguments return `isError: true` with a message saying what to fix.

### `search_spots`

Find spots in an area, by keyword, or both.

| Param | Type | Notes |
|---|---|---|
| `lat`, `lng` | number | Centre point. Use with `radius_km`. |
| `radius_km` | number | Default 15, max 50. |
| `bbox` | `{west, south, east, north}` | Instead of `lat`/`lng`. Max 2° each way. |
| `keyword` | string | Matches spot name, town or country (case-insensitive), ≤ 80 characters. Alone, it searches everywhere. |
| `types` | string[] | Any of the type keys below. |
| `amenities` | string[] | The spot must have all of them. Keys below. |
| `min_rating` | number | 0–5. |
| `has_photos` | boolean | Only spots with photos. |
| `sort` | `distance` \| `rating` \| `reviews` | Default `distance` with an area, `rating` without one. |
| `limit` | integer | Default 15, max 50. |

Example arguments:

```json
{ "lat": 36.013, "lng": -5.605, "radius_km": 25, "types": ["nature", "parking"], "amenities": ["water"], "keyword": "playa", "limit": 5 }
```

Example result:

```json
{
  "matched": 4,
  "returned": 4,
  "results": [
    {
      "id": "702230",
      "name": "Playa Valdevaqueros, Tarifa",
      "type": "parking",
      "rating": 4,
      "reviews": 2,
      "distance_km": 10.2,
      "lat": 36.07019,
      "lng": -5.69309,
      "url": "https://your-p5n-domain/702230",
      "maps_url": "https://www.google.com/maps/search/?api=1&query=36.070193,-5.693093"
    }
  ]
}
```

`matched` counts every spot that passed the filters; `returned` is how many are listed. A `note` field appears when an area holds more spots than one query scans (2,000). Results then favour the best rated, so narrow the radius for a complete list.

**Type keys:** `nature` (wild spot in nature, what most people call wild camping), `parking` (day and night), `parking_day` (no overnight), `camping`, `farm`, `free_aire`, `paid_aire`, `private_aire`, `aire`, `aire_cc`, `picnic`, `offroad` (needs a 4x4), `service_area`, `service_only`, `dump_station`, `establishment`, `sports`. Spots with a type outside this list come back as `other`.

**Amenity keys:** `wifi`, `shower`, `electricity`, `pets`, `water`, `toilet`, `rubbish_bin`, `black_water`, `grey_water`, `swimming`, `pool`, `laundry`, `gas`, `lpg`, `mobile_data`, `vehicle_wash`, `bakery`, `playground`, `winter_parking`, `viewpoint`, `hiking`, `mountain_bike`, `climbing`, `whitewater`, `windsurf`, `fishing`, `shore_fishing`, `motorbike`, `sightseeing`.

### `get_spot`

Full details for one spot (`id`) or up to 10 (`ids`, fetched in parallel).

| Param | Type | Notes |
|---|---|---|
| `id` | string | One spot id (digits), e.g. `"702230"`. |
| `ids` | string[] | Up to 10 ids. |
| `reviews` | integer | Latest reviews to include, default 3, max 20. Each is cut to 400 characters. |
| `photos` | integer | Photo URLs to include, default 3, max 10. |
| `full_description` | boolean | Whole description instead of the first 800 characters. |

Result fields: `id`, `name`, `type`, `type_label`, `town`, `country`, `lat`, `lng`, `rating`, `review_count`, `amenities` (keys), `description`, `address`, `parking_price`, `services_price` (`free`, `paid`, or the listed price), `max_height_m`, `places`, `open` (e.g. `all_year`), `website`, `phone`, `photo_count`, `photos`, `reviews` (`rating`, `date`, `text`), `url`, `maps_url`.

With `ids`, the result is `{ "spots": [...] }`. A spot that failed comes back as `{ "id": "...", "error": "not found" }` without failing the others.

### `find_ev_chargers`

Public EV chargers. Private chargers and chargers with unknown access are left out. By default only Type 2 (socket or tethered cable) is included.

In Spain, the official public register (DGT/MITECO, refreshed daily) is the primary source and Open Charge Map fills the gaps. A charger listed in both is returned once, as the register's entry. A charger only on Open Charge Map in Spain comes back with `in_official_register: false`. Outside Spain, Open Charge Map is the only source and `in_official_register` is `null`.

| Param | Type | Notes |
|---|---|---|
| `lat`, `lng` | number | Centre point, for example a spot's coordinates. |
| `radius_km` | number | Default 5, max 20. |
| `bbox` | object | Instead of `lat`/`lng`; keep it under about 40 km across. |
| `min_kw` | number | For example 11 or 22. Compared to the selected socket types. Street-light sockets are about 4 kW. |
| `include_operators` | string[] | Only these networks (case-insensitive substring), e.g. `zunder`. |
| `exclude_operators` | string[] | Skip these networks (case-insensitive substring), e.g. `acciona`. |
| `connector_types` | string[] | `type2-socket`, `type2-tethered`, `ccs2`, `chademo`, `schuko`. Default is both Type 2 kinds. |
| `limit` | integer | Default 15, max 50. |

Result: `{ matched, returned, note?, chargers: [...], attribution }`, sorted by distance. Each charger has:

| Field | Notes |
|---|---|
| `id` | `<source>:<id>`, e.g. `ocm:213037`. |
| `title`, `operator`, `address` | `operator` when the source names it (Open Charge Map compact replies are filled from its reference data). |
| `kw` | Highest Type 2 power, or the highest other plug if there is no Type 2. |
| `connectors` | List of `{ type, label, n, kw? }`, e.g. Type 2 socket and CCS2. |
| `access`, `hours`, `pay` | `hours` and `pay` when the source has them (the register usually does). |
| `distance_km`, `lat`, `lng` | |
| `source` | `Spain's official register (DGT/MITECO)` or `Open Charge Map`. |
| `in_official_register` | `true`, `false` (Spain, but the register does not list it), or `null` (no register for that country). |
| `last_verified` | `YYYY-MM-DD` the source last verified or updated it. |
| `maps_url` | Google Maps at the exact coordinates. |
| `source_url` | The exact pin at the source (Open Charge Map `map.openchargemap.io/?id=`). For a register entry it is the merged Open Charge Map pin, or `null`: the register has no public page per charger. |
| `also_on` | Other sources that list the same charger, with their pin links. |

`note` appears when a dense area hit a source's 500-result cap, or when a source was unavailable.

### `geocode`

Place name to coordinates (OpenStreetMap data through Photon).

| Param | Type | Notes |
|---|---|---|
| `query` | string | Required. Add the country to disambiguate: `"Tarifa, Spain"`. |
| `near_lat`, `near_lng` | number | Prefer matches near this point. |
| `limit` | integer | Default 5, max 10. |

Result: `{ places: [{ name, kind, region, country, country_code, lat, lng, bbox? }] }`, best match first. A `bbox` can go straight into `search_spots` when it is under 2° each way.

### `list_filters`

No params. Returns the type keys (with labels and hints), amenity keys (with labels), sort options and every limit. The same values are already listed in each tool's input schema, so most agents never need this tool.

## Limits

| | Default | Max |
|---|---|---|
| `search_spots` radius | 15 km | 50 km |
| `search_spots` bbox | | 2° × 2° |
| `search_spots` results | 15 | 50 |
| `get_spot` ids per call | | 10 |
| `get_spot` reviews / photos | 3 / 3 | 20 / 10 |
| `find_ev_chargers` radius | 5 km | 20 km |
| `find_ev_chargers` results | 15 | 50 |
| `geocode` results | 5 | 10 |

## Caching and speed

The server runs on the Worker at the edge and keeps no session state, so every request is independent. Upstream answers are kept in the Cloudflare edge cache only (no D1, R2 or KV writes):

| Data | Cached for |
|---|---|
| Spot searches | 15 minutes |
| Spot details | 1 hour |
| EV chargers | 6 hours per tile (shared with the map's EV layer); 5 minutes if a source failed |
| Geocoding | 7 days |

Search areas are rounded outward to a 0.05° grid before they reach the backend, so nearby searches share one cache entry. Filters, radius and sorting are then applied at the edge. Repeat calls in the same area usually answer in tens of milliseconds; the first call in a new area waits on the backend (typically 0.2–1 s).

## Data and attribution

Spots come from the p5n database. EV chargers come from Spain's public charging point register (MITECO, published by the [DGT National Access Point](https://nap.dgt.es/), CC BY) and [Open Charge Map](https://openchargemap.org) (CC BY 4.0). Geocoding uses [Photon](https://photon.komoot.io) with data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
