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

var attributeDefs = []map[string]any{
	{"bit_index": 0, "column_name": "attrs0", "key": "wifi", "label": "WiFi"},
	{"bit_index": 1, "column_name": "attrs0", "key": "douche", "label": "Shower"},
	{"bit_index": 2, "column_name": "attrs0", "key": "electricite", "label": "Electricity"},
	{"bit_index": 3, "column_name": "attrs0", "key": "animaux", "label": "Pets allowed"},
	{"bit_index": 4, "column_name": "attrs0", "key": "eau", "label": "Water"},
	{"bit_index": 5, "column_name": "attrs0", "key": "baignade", "label": "Swimming"},
	{"bit_index": 6, "column_name": "attrs0", "key": "poubelle", "label": "Rubbish bin"},
	{"bit_index": 7, "column_name": "attrs0", "key": "wc", "label": "Toilet"},
	{"bit_index": 8, "column_name": "attrs0", "key": "parking", "label": "Parking"},
	{"bit_index": 9, "column_name": "attrs0", "key": "piscine", "label": "Pool"},
	{"bit_index": 10, "column_name": "attrs0", "key": "laverie", "label": "Laundry"},
	{"bit_index": 11, "column_name": "attrs0", "key": "gaz", "label": "Gas"},
	{"bit_index": 12, "column_name": "attrs0", "key": "donnees", "label": "Mobile data"},
	{"bit_index": 13, "column_name": "attrs0", "key": "acces_handi", "label": "Accessible"},
	{"bit_index": 14, "column_name": "attrs0", "key": "bbq", "label": "BBQ"},
	{"bit_index": 15, "column_name": "attrs0", "key": "poussette", "label": "Stroller OK"},
	{"bit_index": 16, "column_name": "attrs1", "key": "sport", "label": "Sports"},
	{"bit_index": 17, "column_name": "attrs1", "key": "jeux", "label": "Playground"},
	{"bit_index": 18, "column_name": "attrs1", "key": "restaurant", "label": "Restaurant"},
	{"bit_index": 19, "column_name": "attrs1", "key": "boulangerie", "label": "Bakery"},
	{"bit_index": 20, "column_name": "attrs1", "key": "supermarche", "label": "Supermarket"},
	{"bit_index": 21, "column_name": "attrs1", "key": "pharmacie", "label": "Pharmacy"},
	{"bit_index": 22, "column_name": "attrs1", "key": "laverie_auto", "label": "Car wash"},
	{"bit_index": 23, "column_name": "attrs1", "key": "piste", "label": "Track/trail"},
	{"bit_index": 24, "column_name": "attrs1", "key": "peche", "label": "Fishing"},
	{"bit_index": 25, "column_name": "attrs1", "key": "velo", "label": "Cycling"},
	{"bit_index": 26, "column_name": "attrs1", "key": "ski", "label": "Ski"},
	{"bit_index": 27, "column_name": "attrs1", "key": "plongee", "label": "Diving"},
	{"bit_index": 28, "column_name": "attrs1", "key": "location", "label": "Rental"},
	{"bit_index": 29, "column_name": "attrs1", "key": "visite", "label": "Visit/tour"},
	{"bit_index": 30, "column_name": "attrs1", "key": "camping", "label": "Camping"},
	{"bit_index": 31, "column_name": "attrs1", "key": "naturiste", "label": "Naturist"},
}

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
