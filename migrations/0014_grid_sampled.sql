-- Track MCP-style multi-point grid queries so skip logic only trusts full sweeps.

ALTER TABLE discovery_queries ADD COLUMN grid_sampled INTEGER NOT NULL DEFAULT 0;
