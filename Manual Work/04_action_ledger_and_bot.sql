-- Run as a PostgreSQL administrator in database sale_alds.
-- Adds R1 action accountability ledger, R3 WhatsApp inbound reply & field note tables,
-- and R4 TM rank snapshot persistence. Idempotent and safe to re-run.

-- =========================================================================
-- 1. public.action_ledger (R1: Action Memory & Promises vs. Reality Ledger)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.action_ledger (
    id                    BIGSERIAL PRIMARY KEY,
    action_key            TEXT NOT NULL UNIQUE,
    recommendation_id     TEXT,
    persona               TEXT,
    priority              TEXT NOT NULL DEFAULT 'P1 - Immediate',
    scope_type            TEXT,
    target_entity         TEXT NOT NULL,
    erp_code              TEXT,
    state                 TEXT,
    tm                    TEXT,
    coordinator           TEXT,
    owner                 TEXT NOT NULL,
    decision_title        TEXT NOT NULL,
    action_plan           TEXT,
    first_flagged_date    DATE NOT NULL,
    last_seen_date        DATE NOT NULL,
    status                TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
    ignored_days          INTEGER NOT NULL DEFAULT 1,
    daily_impact_rs       NUMERIC NOT NULL DEFAULT 0,
    daily_impact_litres   NUMERIC NOT NULL DEFAULT 0,
    cumulative_loss_rs    NUMERIC NOT NULL DEFAULT 0,
    cumulative_loss_litres NUMERIC NOT NULL DEFAULT 0,
    recovered_rs          NUMERIC NOT NULL DEFAULT 0,
    recovered_litres      NUMERIC NOT NULL DEFAULT 0,
    closed_date           DATE,
    closed_reason         TEXT,
    evidence_ids          JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata              JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_action_ledger_status_last_seen
    ON public.action_ledger (status, last_seen_date DESC);

CREATE INDEX IF NOT EXISTS idx_action_ledger_erp_code
    ON public.action_ledger (erp_code);

CREATE INDEX IF NOT EXISTS idx_action_ledger_tm
    ON public.action_ledger (tm);

CREATE INDEX IF NOT EXISTS idx_action_ledger_first_flagged
    ON public.action_ledger (first_flagged_date DESC);

-- =========================================================================
-- 2. public.station_field_notes (R3: WhatsApp Field Replies & Station 360)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.station_field_notes (
    id            BIGSERIAL PRIMARY KEY,
    note_date     DATE NOT NULL,
    erp_code      TEXT NOT NULL,
    station_name  TEXT,
    tm            TEXT,
    sender_phone  TEXT NOT NULL,
    sender_role   TEXT NOT NULL,
    command_type  TEXT NOT NULL CHECK (command_type IN ('1', '2', 'MY')),
    action_status TEXT,
    reason_text   TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_station_field_notes_erp_date
    ON public.station_field_notes (erp_code, note_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_station_field_notes_date
    ON public.station_field_notes (note_date DESC);

-- =========================================================================
-- 3. public.whatsapp_inbound_log (R3: Inbound Audit & Rejection Log)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.whatsapp_inbound_log (
    id               BIGSERIAL PRIMARY KEY,
    received_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    sender_phone     TEXT NOT NULL,
    normalized_phone TEXT,
    authorized       BOOLEAN NOT NULL,
    mapped_name      TEXT,
    mapped_role      TEXT,
    raw_body         TEXT NOT NULL,
    command_parsed   TEXT,
    erp_code         TEXT,
    reply_sent       TEXT,
    error_message    TEXT
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_inbound_log_received_at
    ON public.whatsapp_inbound_log (received_at DESC);

CREATE INDEX IF NOT EXISTS idx_whatsapp_inbound_log_norm_phone
    ON public.whatsapp_inbound_log (normalized_phone, received_at DESC);

-- =========================================================================
-- 4. public.tm_rank_snapshots (R4: Daily TM Rank & Streak Snapshots)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.tm_rank_snapshots (
    snapshot_date  DATE NOT NULL,
    tm             TEXT NOT NULL,
    state          TEXT,
    rank           INTEGER NOT NULL,
    total_sale_qty NUMERIC NOT NULL DEFAULT 0,
    daily_target   NUMERIC NOT NULL DEFAULT 0,
    efficiency_pct NUMERIC NOT NULL DEFAULT 0,
    mtd_pct        NUMERIC NOT NULL DEFAULT 0,
    digital_pct    NUMERIC NOT NULL DEFAULT 0,
    streak_days    INTEGER NOT NULL DEFAULT 0,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (snapshot_date, tm)
);

CREATE INDEX IF NOT EXISTS idx_tm_rank_snapshots_date_rank
    ON public.tm_rank_snapshots (snapshot_date DESC, rank ASC);

CREATE INDEX IF NOT EXISTS idx_tm_rank_snapshots_tm_date
    ON public.tm_rank_snapshots (tm, snapshot_date DESC);

-- =========================================================================
-- 5. Role & Sequence Grants
-- =========================================================================
GRANT SELECT ON
    public.action_ledger,
    public.station_field_notes,
    public.whatsapp_inbound_log,
    public.tm_rank_snapshots
TO bot_reader;

GRANT SELECT, INSERT, UPDATE ON
    public.action_ledger,
    public.station_field_notes,
    public.whatsapp_inbound_log,
    public.tm_rank_snapshots
TO bot_loader;

GRANT USAGE, SELECT ON SEQUENCE
    public.action_ledger_id_seq,
    public.station_field_notes_id_seq,
    public.whatsapp_inbound_log_id_seq
TO bot_loader;
