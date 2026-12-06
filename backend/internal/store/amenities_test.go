package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/irgipaulius/p5n/backend/internal/db"
	_ "modernc.org/sqlite"
)

func TestAmenityBitsFromParkRow(t *testing.T) {
	row := map[string]any{"wifi": "1", "douche": "1", "point_eau": "0", "eau_noire": "1", "visites": float64(1), "nb_photos": "5", "photos": []any{"a"}}
	got := AmenityBits(row)
	want := 1<<0 | 1<<1 | 1<<7 | 1<<28
	if got != want {
		t.Fatalf("bits = %b, want %b", got, want)
	}
	if n := PhotoCount(row); n != 5 {
		t.Fatalf("photo count = %d, want 5", n)
	}
	if n := PhotoCount(map[string]any{"photos": []any{"a", "b"}}); n != 2 {
		t.Fatalf("photo count fallback = %d, want 2", n)
	}
	seen := map[int]bool{}
	for _, a := range Amenities {
		if a.Bit < 0 || a.Bit > 30 || seen[a.Bit] {
			t.Fatalf("bad or duplicate bit %d", a.Bit)
		}
		seen[a.Bit] = true
	}
}

// Regression: scraped spots were stored with attrs0 = 0 and photo_count = 0,
// so every amenity and has_photos filter returned nothing.
func TestUpsertStoresAmenitiesAndPhotosForSearch(t *testing.T) {
	ctx := context.Background()
	conn, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "p.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := db.MigrateUp(ctx, conn); err != nil {
		t.Fatal(err)
	}
	s := &Store{DB: conn}
	row := map[string]any{"wifi": "1", "point_eau": "1", "nb_photos": "3"}
	p := Place{ID: "7", Lat: 36.07, Lng: -5.69, Type: "PN", Name: "Beach", Attrs0: AmenityBits(row), PhotoCount: PhotoCount(row)}
	if _, err := s.Upsert(ctx, p, `{}`); err != nil {
		t.Fatal(err)
	}
	water := 1 << 4
	hits, err := s.Search(ctx, SearchQuery{Attrs0: water, HasAttrs0: true, HasPhotos: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 1 || hits[0].ID != "7" {
		t.Fatalf("search with water+photos = %+v, want spot 7", hits)
	}
	full, ok, err := s.GetFull(ctx, "7")
	if err != nil || !ok {
		t.Fatal(ok, err)
	}
	if full.Attrs0 != p.Attrs0 || full.PhotoCount != 3 {
		t.Fatalf("stored attrs0=%d photos=%d", full.Attrs0, full.PhotoCount)
	}
}
