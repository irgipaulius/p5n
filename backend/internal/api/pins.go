package api

import (
	"net/http"
	"strconv"
)

// typeInt matches shared/place-types.ts TYPE_TO_INT, the pin "t" the map draws.
var typeInt = map[string]int{
	"C": 1, "F": 2, "P": 3, "PN": 4, "PJ": 5, "OR": 6, "AR": 7, "AC": 8, "ACC_PR": 9,
	"PSS": 10, "SF": 11, "E": 12, "APN": 13, "ACC_G": 14, "ACC_P": 15, "ASS": 16, "DS": 17,
}

func pinType(code string) int {
	if n, ok := typeInt[code]; ok {
		return n
	}
	if n, err := strconv.Atoi(code); err == nil && n >= 1 && n <= 17 {
		return n
	}
	return 3
}

type pin struct {
	ID  string  `json:"id"`
	Lat float64 `json:"lat"`
	Lng float64 `json:"lng"`
	T   int     `json:"t"`
}

// viewportPins is the map's zoomed-in pin feed (same shape the map Worker served from PMTiles).
func (a *API) viewportPins(w http.ResponseWriter, r *http.Request) {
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
	if limit <= 0 || limit > 2500 {
		limit = 2500
	}
	rows, err := a.Store.BBox(r.Context(), west, south, east, north, "", limit)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	pins := make([]pin, 0, len(rows))
	for _, p := range rows {
		pins = append(pins, pin{ID: p.ID, Lat: p.Lat, Lng: p.Lng, T: pinType(p.Type)})
	}
	w.Header().Set("cache-control", "public, max-age=60")
	write(w, 200, map[string]any{"pins": pins})
}
