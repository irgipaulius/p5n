package store

import (
	"fmt"
	"strconv"
	"strings"
)

// Amenity is one facility flag park4night returns on a spot, stored as one bit of places.attrs0.
type Amenity struct {
	Bit   int    // bit in attrs0
	Field string // park4night field name ("0"/"1")
	Key   string
	Label string
}

// Amenities lists every facility flag park4night actually sends. All bits live in attrs0;
// attrs1 is unused. Keep in step with shared/mcp-catalog.ts and the map's ATTR_ICONS.
var Amenities = []Amenity{
	{0, "wifi", "wifi", "WiFi"},
	{1, "douche", "shower", "Shower"},
	{2, "electricite", "electricity", "Electricity"},
	{3, "animaux", "pets", "Pets allowed"},
	{4, "point_eau", "water", "Drinking water"},
	{5, "wc_public", "toilet", "Public toilet"},
	{6, "poubelle", "rubbish_bin", "Rubbish bin"},
	{7, "eau_noire", "black_water", "Black water dump"},
	{8, "eau_usee", "grey_water", "Grey water dump"},
	{9, "baignade", "swimming", "Swimming"},
	{10, "piscine", "pool", "Pool"},
	{11, "laverie", "laundry", "Laundry"},
	{12, "gaz", "gas", "Gas bottles"},
	{13, "gpl", "lpg", "LPG"},
	{14, "donnees_mobile", "mobile_data", "Mobile data"},
	{15, "lavage", "vehicle_wash", "Vehicle wash"},
	{16, "boulangerie", "bakery", "Bakery"},
	{17, "jeux_enfants", "playground", "Playground"},
	{18, "caravaneige", "winter_parking", "Winter caravan parking"},
	{19, "point_de_vue", "viewpoint", "Viewpoint"},
	{20, "rando", "hiking", "Hiking"},
	{21, "vtt", "mountain_bike", "Mountain biking"},
	{22, "escalade", "climbing", "Climbing"},
	{23, "eaux_vives", "whitewater", "Whitewater"},
	{24, "windsurf", "windsurf", "Windsurf / kitesurf"},
	{25, "peche", "fishing", "Fishing"},
	{26, "peche_pied", "shore_fishing", "Shore fishing"},
	{27, "moto", "motorbike", "Motorbike"},
	{28, "visites", "sightseeing", "Sightseeing"},
}

// AmenityBits packs a raw park4night row's facility flags into attrs0.
func AmenityBits(row map[string]any) int {
	bits := 0
	for _, a := range Amenities {
		if flag(row[a.Field]) {
			bits |= 1 << a.Bit
		}
	}
	return bits
}

// PhotoCount reads nb_photos, falling back to the length of the photos list.
func PhotoCount(row map[string]any) int {
	switch v := row["nb_photos"].(type) {
	case float64:
		if v > 0 {
			return int(v)
		}
	case string:
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n > 0 {
			return n
		}
	}
	if list, ok := row["photos"].([]any); ok {
		return len(list)
	}
	return 0
}

func flag(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case float64:
		return x == 1
	case string:
		s := strings.ToLower(strings.TrimSpace(x))
		return s == "1" || s == "true" || s == "oui" || s == "yes"
	case nil:
		return false
	default:
		return fmt.Sprint(x) == "1"
	}
}
