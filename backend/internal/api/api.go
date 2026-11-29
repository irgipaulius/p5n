package api

import (
	"encoding/json"
	"math"
	"net/http"
	"strconv"

	"github.com/irgipaulius/p5n/backend/internal/bake"
	"github.com/irgipaulius/p5n/backend/internal/landmask"
	"github.com/irgipaulius/p5n/backend/internal/spiral"
	"github.com/irgipaulius/p5n/backend/internal/store"
)

type API struct {
	Store *store.Store
	Bake  func() error
}

func (a *API) Register(m *http.ServeMux) {
	m.HandleFunc("GET /api/places/{id}", a.place)
	m.HandleFunc("GET /api/places", a.bbox)
	m.HandleFunc("GET /api/search", a.search)
	m.HandleFunc("GET /api/attributes", a.attributes)
	m.HandleFunc("GET /api/stats", a.stats)
	m.HandleFunc("GET /api/tiles/viewport-pins", a.viewportPins)
	m.HandleFunc("GET /api/scrape", a.scrapeGet)
	m.HandleFunc("POST /api/scrape", a.scrapePost)
	m.HandleFunc("POST /api/tiles/bake", a.bake)
	m.HandleFunc("GET /api/tiles/bake/status", a.bakeStatus)
}

func (a *API) place(w http.ResponseWriter, r *http.Request) {
	p, ok, err := a.Store.GetFull(r.Context(), r.PathValue("id"))
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if !ok {
		write(w, 404, map[string]any{"error": "not found"})
		return
	}
	write(w, 200, placeView(p))
}

func (a *API) search(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	sq := store.SearchQuery{Q: q.Get("q"), Limit: atoi(q.Get("limit"))}
	if west, e1 := strconv.ParseFloat(q.Get("west"), 64); e1 == nil {
		if south, e2 := strconv.ParseFloat(q.Get("south"), 64); e2 == nil {
			if east, e3 := strconv.ParseFloat(q.Get("east"), 64); e3 == nil {
				if north, e4 := strconv.ParseFloat(q.Get("north"), 64); e4 == nil {
					sq.West, sq.South, sq.East, sq.North = west, south, east, north
					sq.HasBBox = true
				}
			}
		}
	}
	if v, err := strconv.ParseFloat(q.Get("min_rating"), 64); err == nil {
		sq.MinRating = v
	}
	sq.HasPhotos = q.Get("has_photos") == "1"
	if v, err := strconv.Atoi(q.Get("attrs0")); err == nil {
		sq.Attrs0, sq.HasAttrs0 = v, true
	}
	if v, err := strconv.Atoi(q.Get("attrs1")); err == nil {
		sq.Attrs1, sq.HasAttrs1 = v, true
	}
	hits, err := a.Store.Search(r.Context(), sq)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("content-type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("cache-control", "no-store")
	flusher, _ := w.(http.Flusher)
	enc := json.NewEncoder(w)
	for _, h := range hits {
		rating := any(nil)
		if h.Rating != nil {
			rating = *h.Rating
		}
		if err := enc.Encode(map[string]any{
			"id": h.ID, "lat": h.Lat, "lng": h.Lng, "t": h.T, "type": h.Type,
			"name": h.Name, "rating": rating, "reviews": h.Reviews,
		}); err != nil {
			return
		}
		if flusher != nil {
			flusher.Flush()
		}
	}
}

func atoi(s string) int {
	n, _ := strconv.Atoi(s)
	return n
}

func (a *API) attributes(w http.ResponseWriter, r *http.Request) {
	write(w, 200, map[string]any{"attributes": attributeDefs})
}

func (a *API) bbox(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	west, e1 := strconv.ParseFloat(q.Get("west"), 64)
	south, e2 := strconv.ParseFloat(q.Get("south"), 64)
	east, e3 := strconv.ParseFloat(q.Get("east"), 64)
	north, e4 := strconv.ParseFloat(q.Get("north"), 64)
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil {
		write(w, 400, map[string]string{"error": "bbox required"})
		return
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	rows, err := a.Store.BBox(r.Context(), west, south, east, north, q.Get("type"), limit)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	write(w, 200, map[string]any{"places": rows, "n": len(rows)})
}

func (a *API) stats(w http.ResponseWriter, r *http.Request) {
	n, err := a.Store.Count(r.Context())
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cur, _ := a.Store.Cursor(r.Context())
	pol, _ := a.Store.Policy(r.Context())
	here := scrapeHere(cur, pol)
	if lat, lng, at, ok, err := a.Store.LastProbe(r.Context()); err == nil && ok {
		here["last_probe"] = map[string]any{"lat": lat, "lng": lng, "at": at}
	}
	if p, ok := here["lat"].(float64); ok {
		lng, _ := here["lng"].(float64)
		if nearby, err := a.Store.NearbyPlaces(r.Context(), p, lng, pol.MergeKm); err == nil {
			here["nearby_places"] = nearby
			here["skipping"] = here["surface"] == "water" || nearby >= spiral.CoveredPlaceMin
		}
	}
	write(w, 200, map[string]any{
		"places":        n,
		"cursor":        cur,
		"policy":        pol,
		"here":          here,
		"tile_manifest": bake.Prog.Manifest(),
	})
}

func scrapeHere(cur store.Cursor, pol store.Policy) map[string]any {
	origin := spiral.Point{Lat: pol.OriginLat, Lng: pol.OriginLng}
	p := spiral.Position(spiral.State{RKm: cur.RKm, Theta: cur.Theta, StepKm: cur.StepKm}, origin)
	surface := "water"
	if landmask.NearLand(p.Lat, p.Lng) {
		surface = "land"
	}
	name := "custom"
	if math.Abs(pol.OriginLat-37.9922) < 0.05 && math.Abs(pol.OriginLng+1.1307) < 0.05 {
		name = "Murcia"
	}
	bearing := math.Mod(cur.Theta*180/math.Pi, 360)
	if bearing < 0 {
		bearing += 360
	}
	return map[string]any{
		"lat": p.Lat, "lng": p.Lng,
		"r_km": cur.RKm, "bearing_deg": math.Round(bearing),
		"step_km": cur.StepKm, "lap": cur.Lap,
		"surface": surface, "enabled": pol.Enabled,
		"origin_name": name, "origin_lat": pol.OriginLat, "origin_lng": pol.OriginLng,
	}
}

func (a *API) scrapeGet(w http.ResponseWriter, r *http.Request) {
	pol, err := a.Store.Policy(r.Context())
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cur, _ := a.Store.Cursor(r.Context())
	write(w, 200, map[string]any{"policy": pol, "cursor": cur})
}

func (a *API) scrapePost(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled *bool    `json:"enabled"`
		DelayMs *int     `json:"delay_ms"`
		StepMin *float64 `json:"step_min_km"`
		StepMax *float64 `json:"step_max_km"`
		MergeKm *float64 `json:"merge_km"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		write(w, 400, map[string]string{"error": "json"})
		return
	}
	pol, err := a.Store.Policy(r.Context())
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if body.Enabled != nil {
		pol.Enabled = *body.Enabled
	}
	if body.DelayMs != nil && *body.DelayMs >= 150 {
		pol.DelayMs = *body.DelayMs
	}
	if body.StepMin != nil {
		pol.StepMin = *body.StepMin
	}
	if body.StepMax != nil {
		pol.StepMax = *body.StepMax
	}
	if body.MergeKm != nil {
		pol.MergeKm = *body.MergeKm
	}
	if err := a.Store.SavePolicy(r.Context(), pol); err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	write(w, 200, map[string]any{"policy": pol, "cursor_unchanged": true})
}

func (a *API) bakeStatus(w http.ResponseWriter, r *http.Request) {
	write(w, 200, bake.Prog.Manifest())
}

func (a *API) bake(w http.ResponseWriter, r *http.Request) {
	if a.Bake == nil {
		write(w, 503, map[string]string{"error": "bake is not configured"})
		return
	}
	if err := a.Bake(); err != nil {
		write(w, 409, map[string]string{"error": err.Error()})
		return
	}
	write(w, 202, map[string]string{"status": "started"})
}

func write(w http.ResponseWriter, status int, v any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
