package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"strings"
	"time"
)

type Store struct {
	DB *sql.DB
}

type Place struct {
	ID      string   `json:"id"`
	Lat     float64  `json:"lat"`
	Lng     float64  `json:"lng"`
	Type    string   `json:"type"`
	Rating  *float64 `json:"rating,omitempty"`
	Reviews int      `json:"review_count"`
	Name    string   `json:"name,omitempty"`
	City    string   `json:"city,omitempty"`
	Country string   `json:"country,omitempty"`
	// Attrs0 is the amenity bitmask (see Amenities); PhotoCount feeds has_photos.
	Attrs0     int `json:"-"`
	PhotoCount int `json:"-"`
}

type Cursor struct {
	RKm    float64
	Theta  float64
	StepKm float64
	Lap    int
}

type Policy struct {
	Enabled   bool
	DelayMs   int
	StepMin   float64
	StepMax   float64
	MergeKm   float64
	Cap       int
	OriginLat float64
	OriginLng float64
	RMax      float64
}

func (s *Store) Count(ctx context.Context) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM places`).Scan(&n)
	return n, err
}

func (s *Store) Get(ctx context.Context, id string) (Place, bool, error) {
	var p Place
	var rating sql.NullFloat64
	var name, city, country sql.NullString
	err := s.DB.QueryRowContext(ctx, `
		SELECT place_id, lat, lng, type, rating, review_count, name, city, country
		FROM places WHERE place_id = ?`, id).Scan(
		&p.ID, &p.Lat, &p.Lng, &p.Type, &rating, &p.Reviews, &name, &city, &country,
	)
	if err == sql.ErrNoRows {
		return Place{}, false, nil
	}
	if err != nil {
		return Place{}, false, err
	}
	if rating.Valid {
		p.Rating = &rating.Float64
	}
	p.Name, p.City, p.Country = name.String, city.String, country.String
	return p, true, nil
}

func (s *Store) BBox(ctx context.Context, west, south, east, north float64, typ string, limit int) ([]Place, error) {
	if limit <= 0 || limit > 2500 {
		limit = 800
	}
	q := `
		SELECT place_id, lat, lng, type, rating, review_count, name, city, country
		FROM places
		WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`
	args := []any{south, north, west, east}
	if typ != "" {
		q += ` AND type = ?`
		args = append(args, typ)
	}
	q += ` LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Place
	for rows.Next() {
		var p Place
		var rating sql.NullFloat64
		var name, city, country sql.NullString
		if err := rows.Scan(&p.ID, &p.Lat, &p.Lng, &p.Type, &rating, &p.Reviews, &name, &city, &country); err != nil {
			return nil, err
		}
		if rating.Valid {
			p.Rating = &rating.Float64
		}
		p.Name, p.City, p.Country = name.String, city.String, country.String
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) Cursor(ctx context.Context) (Cursor, error) {
	var c Cursor
	err := s.DB.QueryRowContext(ctx, `SELECT r_km, theta, step_km, lap FROM scrape_cursor WHERE id = 1`).
		Scan(&c.RKm, &c.Theta, &c.StepKm, &c.Lap)
	return c, err
}

func (s *Store) SaveCursor(ctx context.Context, c Cursor) error {
	_, err := s.DB.ExecContext(ctx, `
		UPDATE scrape_cursor SET r_km = ?, theta = ?, step_km = ?, lap = ?, updated_at = ? WHERE id = 1`,
		c.RKm, c.Theta, c.StepKm, c.Lap, time.Now().UTC().Format(time.RFC3339))
	return err
}

func (s *Store) Policy(ctx context.Context) (Policy, error) {
	var p Policy
	var enabled int
	err := s.DB.QueryRowContext(ctx, `
		SELECT enabled, delay_ms, step_min_km, step_max_km, merge_km, filter_cap, origin_lat, origin_lng, r_max_km
		FROM scrape_policy WHERE id = 1`).Scan(
		&enabled, &p.DelayMs, &p.StepMin, &p.StepMax, &p.MergeKm, &p.Cap, &p.OriginLat, &p.OriginLng, &p.RMax,
	)
	p.Enabled = enabled != 0
	return p, err
}

// SavePolicy updates tunables only. It does not touch scrape_cursor.
func (s *Store) SavePolicy(ctx context.Context, p Policy) error {
	en := 0
	if p.Enabled {
		en = 1
	}
	_, err := s.DB.ExecContext(ctx, `
		UPDATE scrape_policy SET enabled = ?, delay_ms = ?, step_min_km = ?, step_max_km = ?,
		  merge_km = ?, filter_cap = ?, origin_lat = ?, origin_lng = ?, r_max_km = ?
		WHERE id = 1`,
		en, p.DelayMs, p.StepMin, p.StepMax, p.MergeKm, p.Cap, p.OriginLat, p.OriginLng, p.RMax)
	return err
}

// NearbyPlaces counts stored pins in a rough box of radiusKm. Used to skip
// a park4night request when this neighborhood is already filled.
func (s *Store) NearbyPlaces(ctx context.Context, lat, lng, radiusKm float64) (int, error) {
	dLat := radiusKm / 111.0
	cos := math.Cos(lat * math.Pi / 180)
	if cos < 0.2 {
		cos = 0.2
	}
	dLng := radiusKm / (111.0 * cos)
	var n int
	err := s.DB.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM places
		WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`,
		lat-dLat, lat+dLat, lng-dLng, lng+dLng).Scan(&n)
	return n, err
}

// LastProbe is the most recent park4night request, if any.
func (s *Store) LastProbe(ctx context.Context) (lat, lng float64, at string, ok bool, err error) {
	err = s.DB.QueryRowContext(ctx, `
		SELECT lat, lng, queried_at FROM probes ORDER BY id DESC LIMIT 1`).Scan(&lat, &lng, &at)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, "", false, nil
	}
	if err != nil {
		return 0, 0, "", false, err
	}
	return lat, lng, at, true, nil
}

func (s *Store) DryNearby(ctx context.Context, lat, lng, radiusKm float64) (bool, error) {
	// Approximate degrees. Good enough to skip re-probes; not a geometry engine.
	d := radiusKm / 111.0
	var n int
	err := s.DB.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM probes
		WHERE new_count = 0 AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`,
		lat-d, lat+d, lng-d, lng+d).Scan(&n)
	return n > 0, err
}

func (s *Store) AddProbe(ctx context.Context, lat, lng float64, wire, fresh int, step, coverKm float64) error {
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO probes (lat, lng, wire_count, new_count, step_km, cover_km, queried_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		lat, lng, wire, fresh, step, coverKm, time.Now().UTC().Format(time.RFC3339))
	return err
}

// ProbeDisk is a previous response whose pins proved a disk of CoverKm.
type ProbeDisk struct {
	Lat     float64
	Lng     float64
	CoverKm float64
}

// ContainingProbe reports a proven disk that contains lat,lng.
// Rows from the old fixed-pitch walker have a NULL cover and are ignored,
// because their step was not a coverage radius.
func (s *Store) ContainingProbe(ctx context.Context, lat, lng float64) (ProbeDisk, bool, error) {
	const boxKm = 800.0
	dLat := boxKm / 111.0
	cos := math.Cos(lat * math.Pi / 180)
	if cos < 0.2 {
		cos = 0.2
	}
	dLng := boxKm / (111.0 * cos)
	rows, err := s.DB.QueryContext(ctx, `
		SELECT lat, lng, cover_km FROM probes
		WHERE cover_km > 0 AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`,
		lat-dLat, lat+dLat, lng-dLng, lng+dLng)
	if err != nil {
		return ProbeDisk{}, false, err
	}
	defer rows.Close()
	var best ProbeDisk
	var found bool
	for rows.Next() {
		var d ProbeDisk
		if err := rows.Scan(&d.Lat, &d.Lng, &d.CoverKm); err != nil {
			return ProbeDisk{}, false, err
		}
		dist := haversineKm(lat, lng, d.Lat, d.Lng)
		if dist < d.CoverKm && (!found || d.CoverKm > best.CoverKm) {
			best = d
			found = true
		}
	}
	return best, found, rows.Err()
}

func haversineKm(lat1, lng1, lat2, lng2 float64) float64 {
	const earth = 6371.0
	p1 := lat1 * math.Pi / 180
	p2 := lat2 * math.Pi / 180
	dLat := (lat2 - lat1) * math.Pi / 180
	dLng := (lng2 - lng1) * math.Pi / 180
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(p1)*math.Cos(p2)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * earth * math.Asin(math.Min(1, math.Sqrt(h)))
}

func (s *Store) Upsert(ctx context.Context, p Place, raw string) (bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var exists int
	err = tx.QueryRowContext(ctx, `SELECT 1 FROM places WHERE place_id = ?`, p.ID).Scan(&exists)
	if err != nil && err != sql.ErrNoRows {
		return false, err
	}
	fresh := err == sql.ErrNoRows
	_, err = tx.ExecContext(ctx, `
		INSERT INTO places (place_id, lat, lng, geohash6, type, rating, review_count, name, city, country, attrs0, attrs1, photo_count, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
		ON CONFLICT(place_id) DO UPDATE SET
		  lat = excluded.lat, lng = excluded.lng, geohash6 = excluded.geohash6,
		  type = excluded.type, rating = excluded.rating, review_count = excluded.review_count,
		  name = excluded.name, city = excluded.city, country = excluded.country,
		  attrs0 = excluded.attrs0, attrs1 = 0, photo_count = excluded.photo_count,
		  updated_at = excluded.updated_at`,
		p.ID, p.Lat, p.Lng, geohash(p.Lat, p.Lng, 6), p.Type, p.Rating, p.Reviews,
		nullStr(p.Name), nullStr(p.City), nullStr(p.Country), p.Attrs0, p.PhotoCount, time.Now().UTC().Format(time.RFC3339))
	if err != nil {
		return false, err
	}
	if raw != "" {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO place_details (place_id, payload_json, updated_at) VALUES (?, ?, ?)
			ON CONFLICT(place_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
			p.ID, raw, time.Now().UTC().Format(time.RFC3339)); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return fresh, nil
}

func nullStr(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return s
}
