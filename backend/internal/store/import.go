package store

import (
	"context"
	"database/sql"
	"fmt"
)

// ImportLegacy copies places from an old p5n sqlite.
// INSERT OR IGNORE so a second run does not duplicate rows.
// The old Germany sweep cursor is not copied: this spiral starts at Murcia.
func ImportLegacy(ctx context.Context, dst *sql.DB, path string) (int, error) {
	if _, err := dst.ExecContext(ctx, `ATTACH DATABASE ? AS legacy`, path); err != nil {
		return 0, fmt.Errorf("attach: %w", err)
	}
	defer dst.ExecContext(ctx, `DETACH DATABASE legacy`)

	res, err := dst.ExecContext(ctx, `
		INSERT OR IGNORE INTO places (place_id, lat, lng, geohash6, type, rating, review_count, name, city, country, updated_at)
		SELECT place_id, lat, lng,
		       COALESCE(NULLIF(geohash6, ''), printf('%.5f,%.5f', lat, lng)),
		       COALESCE(type, '3'), rating, COALESCE(review_count, 0),
		       name, city, country, COALESCE(updated_at, datetime('now'))
		FROM legacy.places
		WHERE lat IS NOT NULL AND lng IS NOT NULL`)
	if err != nil {
		return 0, fmt.Errorf("copy places: %w", err)
	}
	n, _ := res.RowsAffected()
	if err := copyLegacyDetails(ctx, dst); err != nil {
		return int(n), err
	}

	_, err = dst.ExecContext(ctx, `
		INSERT INTO meta (key, value) VALUES ('legacy_import', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, path)
	return int(n), err
}

func copyLegacyDetails(ctx context.Context, dst *sql.DB) error {
	if legacyColumn(ctx, dst, "places", "attrs0") {
		if _, err := dst.ExecContext(ctx, `
			UPDATE places SET
			  attrs0 = COALESCE((SELECT attrs0 FROM legacy.places lp WHERE lp.place_id = places.place_id), attrs0),
			  attrs1 = COALESCE((SELECT attrs1 FROM legacy.places lp WHERE lp.place_id = places.place_id), attrs1)
			WHERE EXISTS (SELECT 1 FROM legacy.places lp WHERE lp.place_id = places.place_id)`); err != nil {
			return fmt.Errorf("copy attrs: %w", err)
		}
	}
	if legacyColumn(ctx, dst, "places", "photo_count") {
		if _, err := dst.ExecContext(ctx, `
			UPDATE places SET photo_count = COALESCE((SELECT photo_count FROM legacy.places lp WHERE lp.place_id = places.place_id), photo_count)
			WHERE EXISTS (SELECT 1 FROM legacy.places lp WHERE lp.place_id = places.place_id)`); err != nil {
			return fmt.Errorf("copy photo_count: %w", err)
		}
	}
	if legacyTable(ctx, dst, "place_details") {
		if _, err := dst.ExecContext(ctx, `
			INSERT INTO place_details (place_id, payload_json, updated_at)
			SELECT place_id, payload_json, updated_at FROM legacy.place_details
			WHERE place_id IN (SELECT place_id FROM places)
			ON CONFLICT(place_id) DO UPDATE SET
			  payload_json = excluded.payload_json,
			  updated_at = excluded.updated_at`); err != nil {
			return fmt.Errorf("copy details: %w", err)
		}
	}
	if legacyTable(ctx, dst, "reviews") {
		if _, err := dst.ExecContext(ctx, `
			INSERT OR IGNORE INTO reviews (review_id, place_id, rating, author, created_at, comment, scraped_at)
			SELECT review_id, place_id, rating, author, created_at, comment, scraped_at
			FROM legacy.reviews
			WHERE place_id IN (SELECT place_id FROM places)`); err != nil {
			return fmt.Errorf("copy reviews: %w", err)
		}
	}
	return nil
}

func legacyColumn(ctx context.Context, db *sql.DB, table, column string) bool {
	var n int
	err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pragma_table_info(?, 'legacy') WHERE name = ?`, table, column).Scan(&n)
	return err == nil && n > 0
}

func legacyTable(ctx context.Context, db *sql.DB, table string) bool {
	var n int
	err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM legacy.sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&n)
	return err == nil && n > 0
}

func NeedsImport(ctx context.Context, db *sql.DB) (bool, error) {
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM places`).Scan(&n); err != nil {
		return false, err
	}
	return n == 0, nil
}
