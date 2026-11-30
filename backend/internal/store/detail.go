package store

import (
	"context"
	"database/sql"
	"strings"
	"time"
)

type Review struct {
	ID        string   `json:"-"`
	Rating    *float64 `json:"rating"`
	Author    string   `json:"author"`
	CreatedAt string   `json:"created_at"`
	Comment   string   `json:"comment"`
}

// FullPlace is one pin plus the stored detail JSON and recent reviews.
type FullPlace struct {
	Place
	Attrs0     int
	Attrs1     int
	PhotoCount int
	Payload    string
	Comments   []Review
}

func (s *Store) GetFull(ctx context.Context, id string) (FullPlace, bool, error) {
	var p FullPlace
	var rating sql.NullFloat64
	var name, city, country, payload sql.NullString
	err := s.DB.QueryRowContext(ctx, `
		SELECT p.place_id, p.lat, p.lng, p.type, p.rating, p.review_count, p.name, p.city, p.country,
		       p.attrs0, p.attrs1, p.photo_count, d.payload_json
		FROM places p
		LEFT JOIN place_details d ON d.place_id = p.place_id
		WHERE p.place_id = ?`, id).Scan(
		&p.ID, &p.Lat, &p.Lng, &p.Type, &rating, &p.Reviews, &name, &city, &country,
		&p.Attrs0, &p.Attrs1, &p.PhotoCount, &payload,
	)
	if err == sql.ErrNoRows {
		return FullPlace{}, false, nil
	}
	if err != nil {
		return FullPlace{}, false, err
	}
	if rating.Valid {
		p.Rating = &rating.Float64
	}
	p.Name, p.City, p.Country = name.String, city.String, country.String
	p.Payload = payload.String

	rows, err := s.DB.QueryContext(ctx, `
		SELECT rating, author, created_at, comment
		FROM reviews WHERE place_id = ? ORDER BY created_at DESC LIMIT 40`, id)
	if err != nil {
		return FullPlace{}, false, err
	}
	defer rows.Close()
	for rows.Next() {
		var rv Review
		var rt sql.NullFloat64
		var author, created sql.NullString
		if err := rows.Scan(&rt, &author, &created, &rv.Comment); err != nil {
			return FullPlace{}, false, err
		}
		if rt.Valid {
			rv.Rating = &rt.Float64
		}
		rv.Author, rv.CreatedAt = author.String, created.String
		p.Comments = append(p.Comments, rv)
	}
	return p, true, rows.Err()
}

// SaveReviews replaces the stored comments for one place and sets review_count.
func (s *Store) SaveReviews(ctx context.Context, placeID string, rows []Review) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM reviews WHERE place_id = ?`, placeID); err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	n := 0
	for _, rv := range rows {
		if rv.ID == "" || strings.TrimSpace(rv.Comment) == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reviews (review_id, place_id, rating, author, created_at, comment, scraped_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			rv.ID, placeID, rv.Rating, nullStr(rv.Author), nullStr(rv.CreatedAt), rv.Comment, now); err != nil {
			return err
		}
		n++
	}
	if _, err := tx.ExecContext(ctx, `UPDATE places SET review_count = ? WHERE place_id = ?`, n, placeID); err != nil {
		return err
	}
	return tx.Commit()
}
