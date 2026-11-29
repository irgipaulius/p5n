-- +goose Up
-- Radius (km) this probe proved. NULL on rows written by the old fixed-pitch walker.
ALTER TABLE probes ADD COLUMN cover_km REAL;

-- +goose Down
SELECT 1;
