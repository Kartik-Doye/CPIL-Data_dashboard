-- Run as a PostgreSQL administrator in database sale_alds.
-- Adds a current station/TM mapping without rewriting sale_tracker history.
CREATE TABLE IF NOT EXISTS public.station_contact_mapping (
    erp_code          TEXT PRIMARY KEY,
    alds_name         TEXT NOT NULL,
    state             TEXT NOT NULL,
    region            TEXT NOT NULL,
    tm                TEXT NOT NULL,
    tm_phone          TEXT,
    coordinator       TEXT,
    coordinator_phone TEXT,
    ss_name           TEXT,
    ss_phone          TEXT,
    source_file       TEXT NOT NULL,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT station_contact_mapping_nonblank
        CHECK (
            LENGTH(TRIM(erp_code)) > 0
            AND LENGTH(TRIM(alds_name)) > 0
            AND LENGTH(TRIM(tm)) > 0
        )
);

-- Idempotent extension for existing installations.
ALTER TABLE public.station_contact_mapping
    ADD COLUMN IF NOT EXISTS tm_phone TEXT,
    ADD COLUMN IF NOT EXISTS coordinator TEXT,
    ADD COLUMN IF NOT EXISTS coordinator_phone TEXT,
    ADD COLUMN IF NOT EXISTS ss_name TEXT,
    ADD COLUMN IF NOT EXISTS ss_phone TEXT;

-- Non-unique lookup indexes (multiple stations/TMs can share a phone number).
CREATE INDEX IF NOT EXISTS idx_station_contact_mapping_tm_phone
    ON public.station_contact_mapping (tm_phone);

CREATE INDEX IF NOT EXISTS idx_station_contact_mapping_coordinator_phone
    ON public.station_contact_mapping (coordinator_phone);

CREATE INDEX IF NOT EXISTS idx_station_contact_mapping_ss_phone
    ON public.station_contact_mapping (ss_phone);

CREATE INDEX IF NOT EXISTS idx_station_contact_mapping_tm
    ON public.station_contact_mapping (tm);

GRANT SELECT ON public.station_contact_mapping TO bot_reader;
GRANT SELECT, INSERT, UPDATE ON public.station_contact_mapping TO bot_loader;
