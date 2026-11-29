-- +goose Up
-- The flat spiral walked off the globe (latitudes past 90°). Start again at
-- Murcia. Stored places stay; the old Germany radius is not a position on this spiral.
UPDATE scrape_policy
SET origin_lat = 37.9922,
    origin_lng = -1.1307,
    r_max_km = 20000
WHERE id = 1;

UPDATE scrape_cursor
SET r_km = 0,
    theta = 0,
    step_km = 28,
    lap = 1,
    updated_at = datetime('now')
WHERE id = 1;

-- +goose Down
UPDATE scrape_policy
SET origin_lat = 51,
    origin_lng = 10,
    r_max_km = 22000
WHERE id = 1;
