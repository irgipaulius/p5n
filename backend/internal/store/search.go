package store

import (
	"context"
	"database/sql"
	"strconv"
	"strings"
)

type SearchHit struct {
	Place
	T int
}

type SearchQuery struct {
	Q         string
	West      float64
	South     float64
	East      float64
	North     float64
	HasBBox   bool
	MinRating float64
	HasPhotos bool
	Attrs0    int
	Attrs1    int
	HasAttrs0 bool
	HasAttrs1 bool
	Limit     int
}

func (s *Store) Search(ctx context.Context, q SearchQuery) ([]SearchHit, error) {
	if q.Limit <= 0 || q.Limit > 2000 {
		q.Limit = 500
	}
	sqlText := `
		SELECT place_id, lat, lng, type, rating, review_count, name
		FROM places WHERE 1=1`
	args := []any{}
	if q.HasBBox {
		sqlText += ` AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?`
		args = append(args, q.South, q.North, q.West, q.East)
	}
	if text := strings.TrimSpace(q.Q); text != "" {
		like := "%" + escapeLike(text) + "%"
		sqlText += ` AND (name LIKE ? ESCAPE '\' OR city LIKE ? ESCAPE '\' OR country LIKE ? ESCAPE '\')`
		args = append(args, like, like, like)
	}
	if q.MinRating > 0 {
		sqlText += ` AND rating >= ?`
		args = append(args, q.MinRating)
	}
	if q.HasPhotos {
		sqlText += ` AND photo_count > 0`
	}
	if q.HasAttrs0 && q.Attrs0 != 0 {
		sqlText += ` AND (attrs0 & ?) = ?`
		args = append(args, q.Attrs0, q.Attrs0)
	}
	if q.HasAttrs1 && q.Attrs1 != 0 {
		sqlText += ` AND (attrs1 & ?) = ?`
		args = append(args, q.Attrs1, q.Attrs1)
	}
	sqlText += ` ORDER BY rating DESC LIMIT ?`
	args = append(args, q.Limit)

	rows, err := s.DB.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SearchHit
	for rows.Next() {
		var h SearchHit
		var rating sql.NullFloat64
		var name sql.NullString
		if err := rows.Scan(&h.ID, &h.Lat, &h.Lng, &h.Type, &rating, &h.Reviews, &name); err != nil {
			return nil, err
		}
		if rating.Valid {
			h.Rating = &rating.Float64
		}
		h.Name = name.String
		h.T = TypeToInt(h.Type)
		out = append(out, h)
	}
	return out, rows.Err()
}

func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}

func TypeToInt(code string) int {
	if n, err := strconv.Atoi(code); err == nil && n >= 1 && n <= 17 {
		return n
	}
	switch code {
	case "C":
		return 1
	case "F":
		return 2
	case "P":
		return 3
	case "PN":
		return 4
	case "PJ":
		return 5
	case "OR":
		return 6
	case "AR":
		return 7
	case "AC":
		return 8
	case "ACC_PR":
		return 9
	case "PSS":
		return 10
	case "SF":
		return 11
	case "E":
		return 12
	case "APN":
		return 13
	case "ACC_G":
		return 14
	case "ACC_P":
		return 15
	case "ASS":
		return 16
	case "DS":
		return 17
	default:
		return 3
	}
}
