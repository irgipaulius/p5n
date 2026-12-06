package api

import (
	"encoding/json"

	"github.com/irgipaulius/p5n/backend/internal/store"
)

var typeLabels = map[int]string{
	1: "Camping", 2: "Farm", 3: "Parking", 4: "Nature", 5: "Parking day",
	6: "4x4 / off-road", 7: "Aire", 8: "Aire CC", 9: "Private aire", 10: "Service area",
	11: "Sports", 12: "Establishment", 13: "Picnic area", 14: "Free aire", 15: "Paid aire",
	16: "Service only", 17: "Dump station",
}

// attributeDefs is what the map's facility filter and detail panel read. All bits are in attrs0.
var attributeDefs = func() []map[string]any {
	out := make([]map[string]any, 0, len(store.Amenities))
	for _, a := range store.Amenities {
		out = append(out, map[string]any{"bit_index": a.Bit, "column_name": "attrs0", "key": a.Key, "label": a.Label})
	}
	return out
}()

func placeView(p store.FullPlace) map[string]any {
	t := store.TypeToInt(p.Type)
	var rating any
	if p.Rating != nil {
		rating = *p.Rating
	}
	comments := p.Comments
	if comments == nil {
		comments = []store.Review{}
	}
	detail := detailObject(p.Payload)
	photoCount := p.PhotoCount
	if n := photoCountOf(detail); n > photoCount {
		photoCount = n
	}
	return map[string]any{
		"place_id":     p.ID,
		"name":         p.Name,
		"type":         p.Type,
		"type_label":   typeLabels[t],
		"city":         p.City,
		"country":      p.Country,
		"lat":          p.Lat,
		"lng":          p.Lng,
		"rating":       rating,
		"review_count": p.Reviews,
		"photo_count":  photoCount,
		"attrs0":       p.Attrs0,
		"attrs1":       p.Attrs1,
		"detail":       detail,
		"reviews":      comments,
	}
}

func photoCountOf(detail any) int {
	m, ok := detail.(map[string]any)
	if !ok {
		return 0
	}
	photos, _ := m["photos"].([]map[string]string)
	if n := len(photos); n > 0 {
		return n
	}
	switch n := m["nb_photos"].(type) {
	case int:
		return n
	case float64:
		return int(n)
	default:
		return 0
	}
}

func detailObject(raw string) any {
	if raw == "" {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		return nil
	}
	photos := normalizePhotos(m["photos"])
	return map[string]any{
		"description":        firstString(m, "description", "description_en", "description_fr", "description_de", "description_es", "description_it", "description_nl"),
		"route":              m["route"],
		"hauteur_limite":     m["hauteur_limite"],
		"prix_stationnement": m["prix_stationnement"],
		"prix_services":      m["prix_services"],
		"date_fermeture":     m["date_fermeture"],
		"nb_places":          m["nb_places"],
		"site":               firstString(m, "site_internet", "site"),
		"tel":                m["tel"],
		"mail":               m["mail"],
		"nb_photos":          len(photos),
		"photos":             photos,
	}
}

func firstString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok && s != "" {
			return s
		}
	}
	return ""
}

// normalizePhotos turns park4night photo objects into the {thumb, large} shape
// the map already renders. Raw rows use link_thumb / link_large; the imported
// slim payload uses plain URL strings.
func normalizePhotos(v any) []map[string]string {
	items, ok := v.([]any)
	if !ok {
		return []map[string]string{}
	}
	out := make([]map[string]string, 0, len(items))
	for _, item := range items {
		switch p := item.(type) {
		case string:
			if p != "" {
				out = append(out, map[string]string{"thumb": p, "large": p})
			}
		case map[string]any:
			large := firstString(p, "large", "link_large", "url", "thumb", "link_thumb")
			thumb := firstString(p, "thumb", "link_thumb", "link_large", "url", "large")
			if large == "" {
				large = thumb
			}
			if thumb == "" {
				thumb = large
			}
			if large == "" {
				continue
			}
			out = append(out, map[string]string{"thumb": thumb, "large": large})
		}
	}
	return out
}
