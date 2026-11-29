package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/irgipaulius/p5n/backend/internal/db"
	_ "modernc.org/sqlite"
)

func TestImportCopiesDetails(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	legacyPath := filepath.Join(dir, "legacy.sqlite")
	dstPath := filepath.Join(dir, "dst.sqlite")

	legacy, err := sql.Open("sqlite", legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = legacy.Exec(`
		CREATE TABLE places (
		  place_id TEXT PRIMARY KEY, lat REAL, lng REAL, geohash6 TEXT, type TEXT,
		  rating REAL, review_count INTEGER, name TEXT, city TEXT, country TEXT,
		  updated_at TEXT, attrs0 INTEGER, attrs1 INTEGER, photo_count INTEGER
		);
		INSERT INTO places VALUES ('42', 38, -1.1, 'sp', 'P', 4.5, 2, 'Forest', 'Murcia', 'ES', '2026-01-01', 5, 0, 3);
		CREATE TABLE place_details (place_id TEXT PRIMARY KEY, payload_json TEXT, updated_at TEXT);
		INSERT INTO place_details VALUES ('42', '{"description":"quiet pines","photos":["https://example/p.jpg"]}', '2026-01-01');
		CREATE TABLE reviews (review_id TEXT, place_id TEXT, rating REAL, author TEXT, created_at TEXT, comment TEXT, scraped_at TEXT);
		INSERT INTO reviews VALUES ('r1', '42', 5, 'ana', '2026-01-01', 'nice', '2026-01-01');
	`)
	legacy.Close()
	if err != nil {
		t.Fatal(err)
	}

	dst, err := sql.Open("sqlite", dstPath)
	if err != nil {
		t.Fatal(err)
	}
	defer dst.Close()
	if _, err := db.MigrateUp(ctx, dst); err != nil {
		t.Fatal(err)
	}
	n, err := ImportLegacy(ctx, dst, legacyPath)
	if err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("imported %d", n)
	}
	full, ok, err := (&Store{DB: dst}).GetFull(ctx, "42")
	if err != nil || !ok {
		t.Fatalf("get %v ok=%v", err, ok)
	}
	if full.Attrs0 != 5 || full.PhotoCount != 3 || full.Payload == "" || len(full.Comments) != 1 {
		t.Fatalf("detail %+v comments %d", full, len(full.Comments))
	}
}
