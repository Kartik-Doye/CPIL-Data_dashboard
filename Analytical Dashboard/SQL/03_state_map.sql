-- 03_state_map.sql
-- Phase 2: state mapping table. Merges applied in all dashboard views:
--   MS -> MH  (Maharashtra consolidation)
--   AP -> TG  (Andhra Pradesh merged into Telangana)
--   KAR / KKA -> KA, RAJ -> RJ, ELANGO / ELANGO R -> TN, full state names -> 2-letter codes

CREATE TABLE IF NOT EXISTS state_map (
    from_state TEXT PRIMARY KEY,
    to_state   TEXT NOT NULL
);

INSERT INTO state_map (from_state, to_state) VALUES
    ('MS', 'MH'),
    ('AP', 'TG'),
    ('KAR', 'KA'),
    ('KKA', 'KA'),
    ('RAJ', 'RJ'),
    ('ELANGO R', 'TN'),
    ('ELANGO', 'TN'),
    ('TAMIL NADU', 'TN'),
    ('TAMILNADU', 'TN'),
    ('MAHARASHTRA', 'MH'),
    ('TELANGANA', 'TG'),
    ('ANDHRA PRADESH', 'TG'),
    ('KARNATAKA', 'KA'),
    ('RAJASTHAN', 'RJ'),
    ('MADHYA PRADESH', 'MP'),
    ('WEST BENGAL', 'WB'),
    ('GUJARAT', 'GJ'),
    ('UTTAR PRADESH', 'UP'),
    ('HARYANA', 'HR')
ON CONFLICT (from_state) DO UPDATE
SET to_state = EXCLUDED.to_state
WHERE state_map.to_state IS DISTINCT FROM EXCLUDED.to_state;

GRANT SELECT ON public.state_map TO bot_reader, bot_loader;
