-- Live scrape cursor for map overlay (updated each filter query).

ALTER TABLE crawler_state ADD COLUMN last_scrape_lat REAL;
ALTER TABLE crawler_state ADD COLUMN last_scrape_lng REAL;
ALTER TABLE crawler_state ADD COLUMN last_scrape_at TEXT;
