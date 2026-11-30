-- +goose Up
-- The previous walker was leaving Spain. Start the distance spiral at Murcia again.
-- Stored places stay.
UPDATE scrape_policy
SET origin_lat = 37.9922,
    origin_lng = -1.1307,
    r_max_km = 20000
WHERE id = 1;

UPDATE scrape_cursor
SET r_km = 0,
    theta = 0,
    step_km = 8,
    lap = 1,
    updated_at = datetime('now')
WHERE id = 1;

-- +goose Down
SELECT 1;
