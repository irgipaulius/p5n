-- Adaptive spiral sweep state (Germany-origin world coverage).
ALTER TABLE crawler_state ADD COLUMN sweep_r_km REAL NOT NULL DEFAULT 0;
ALTER TABLE crawler_state ADD COLUMN sweep_theta REAL NOT NULL DEFAULT 0;
ALTER TABLE crawler_state ADD COLUMN sweep_step_km REAL NOT NULL DEFAULT 0;
