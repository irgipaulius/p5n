package store

import (
	"context"
	"database/sql"
	"strconv"
	"time"
)

func (s *Store) BakeMark(ctx context.Context) (places int, at string, ok bool, err error) {
	var n, when string
	err = s.DB.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = 'bake_places'`).Scan(&n)
	if err == sql.ErrNoRows {
		return 0, "", false, nil
	}
	if err != nil {
		return 0, "", false, err
	}
	places, _ = strconv.Atoi(n)
	_ = s.DB.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = 'bake_at'`).Scan(&when)
	return places, when, true, nil
}

func (s *Store) SaveBakeMark(ctx context.Context, places int) error {
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO meta (key, value) VALUES ('bake_places', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, strconv.Itoa(places))
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `
		INSERT INTO meta (key, value) VALUES ('bake_at', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, now)
	return err
}
