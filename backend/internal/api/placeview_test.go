package api

import (
	"testing"

	"github.com/irgipaulius/p5n/backend/internal/store"
)

func TestPlaceViewPhotosFromPark4Night(t *testing.T) {
	raw := `{
		"description_en":"forest",
		"photos":[
			{"link_thumb":"https://cdn3.park4night.com/a_pt.jpg","link_large":"https://cdn3.park4night.com/a_gd.jpg"},
			"https://cdn3.park4night.com/b.jpg"
		]
	}`
	view := placeView(store.FullPlace{Place: store.Place{ID: "344082", Name: "Aïn El Kerma"}, Payload: raw})
	if view["photo_count"] != 2 {
		t.Fatalf("photo_count %v", view["photo_count"])
	}
	detail, _ := view["detail"].(map[string]any)
	if detail["description"] != "forest" {
		t.Fatalf("description %v", detail["description"])
	}
	photos, _ := detail["photos"].([]map[string]string)
	if len(photos) != 2 {
		t.Fatalf("photos %#v", photos)
	}
	if photos[0]["thumb"] != "https://cdn3.park4night.com/a_pt.jpg" || photos[0]["large"] != "https://cdn3.park4night.com/a_gd.jpg" {
		t.Fatalf("first %#v", photos[0])
	}
	if photos[1]["thumb"] != "https://cdn3.park4night.com/b.jpg" || photos[1]["large"] != photos[1]["thumb"] {
		t.Fatalf("second %#v", photos[1])
	}
}
