-- +goose Up
ALTER TABLE places ADD COLUMN attrs0 INTEGER NOT NULL DEFAULT 0;
ALTER TABLE places ADD COLUMN attrs1 INTEGER NOT NULL DEFAULT 0;
ALTER TABLE places ADD COLUMN photo_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE reviews (
  review_id TEXT NOT NULL,
  place_id TEXT NOT NULL,
  rating REAL,
  author TEXT,
  created_at TEXT,
  comment TEXT NOT NULL DEFAULT '',
  scraped_at TEXT NOT NULL,
  PRIMARY KEY (review_id, place_id)
);

CREATE INDEX idx_reviews_place ON reviews(place_id);

-- +goose Down
DROP INDEX idx_reviews_place;
DROP TABLE reviews;
