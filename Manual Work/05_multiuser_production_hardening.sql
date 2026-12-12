-- Run as a PostgreSQL administrator in database sale_alds (or via `npm run db:migrate`).
-- Multi-user authentication, RBAC sessions, optimistic-locked shared state,
-- append-only audit trail, persistent WhatsApp/AI storage, missing indexes, and least-privilege grants.
-- Idempotent and safe to re-run.

-- =========================================================================
-- 1. Schema Migration History
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version    TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    checksum   TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =========================================================================
-- 2. Optimistic-Locked Settings Table
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.settings (
    key        TEXT PRIMARY KEY,
    value      JSONB NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.settings
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS updated_by TEXT,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- =========================================================================
-- 3. Multi-User Accounts & RBAC Sessions
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.app_users (
    id                    BIGSERIAL PRIMARY KEY,
    username              TEXT NOT NULL UNIQUE,
    display_name          TEXT NOT NULL,
    email                 TEXT,
    password_hash         TEXT NOT NULL,
    role                  TEXT NOT NULL CHECK (role IN ('ADMIN', 'EXECUTIVE', 'STATE_HEAD', 'TM', 'LOGISTICS')),
    assigned_states       JSONB NOT NULL DEFAULT '[]'::jsonb,
    assigned_tm           TEXT,
    is_active             BOOLEAN NOT NULL DEFAULT TRUE,
    must_change_password  BOOLEAN NOT NULL DEFAULT FALSE,
    failed_login_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until          TIMESTAMPTZ,
    last_login_at         TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.app_sessions (
    session_id TEXT PRIMARY KEY,
    user_id    BIGINT NOT NULL,
    csrf_token TEXT NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_user_id
    ON public.app_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_app_sessions_expires_at
    ON public.app_sessions (expires_at);

-- =========================================================================
-- 4. Row-Level Optimistic-Locked Station Actions (Replaces JSON Blob)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.station_actions (
    sale_date  DATE NOT NULL,
    erp_code   TEXT NOT NULL,
    status     TEXT NOT NULL CHECK (status IN ('Open', 'Tanker Dispatched', 'Dispenser Maintenance', 'Stock Confirmed', 'Resolved')),
    note       TEXT NOT NULL DEFAULT '',
    version    INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (sale_date, erp_code)
);

CREATE INDEX IF NOT EXISTS idx_station_actions_date
    ON public.station_actions (sale_date DESC);

-- =========================================================================
-- 5. Append-Only Security & Operations Audit Log
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id          BIGSERIAL PRIMARY KEY,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id     BIGINT,
    username    TEXT,
    user_role   TEXT,
    action      TEXT NOT NULL,
    target_type TEXT,
    target_id   TEXT,
    ip_address  TEXT,
    details     JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_occurred_at
    ON public.audit_logs (occurred_at DESC);

-- =========================================================================
-- 6. Persistent WhatsApp Dispatch Logs & AI Recommendation Cache
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.whatsapp_dispatch_logs (
    id              TEXT PRIMARY KEY,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dispatch_type   TEXT NOT NULL,
    recipient_count INTEGER NOT NULL DEFAULT 0,
    recipients      JSONB NOT NULL DEFAULT '[]'::jsonb,
    status          TEXT NOT NULL,
    summary         TEXT NOT NULL,
    error_message   TEXT,
    triggered_by    TEXT
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_dispatch_logs_occurred_at
    ON public.whatsapp_dispatch_logs (occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.ai_recommendation_cache (
    cache_key  TEXT PRIMARY KEY,
    sale_date  DATE,
    report     JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_recommendation_cache_created_at
    ON public.ai_recommendation_cache (created_at DESC);

-- =========================================================================
-- 7. Missing Performance Index for Station 360° History
-- =========================================================================
CREATE INDEX IF NOT EXISTS idx_sale_tracker_erp_upper
    ON public.sale_tracker (UPPER(TRIM(erp_code)), sale_date DESC);

-- =========================================================================
-- 8. Complete Least-Privilege Grants for bot_reader and bot_loader
-- =========================================================================
GRANT SELECT ON
    public.schema_migrations,
    public.settings,
    public.state_map,
    public.app_users,
    public.app_sessions,
    public.station_actions,
    public.audit_logs,
    public.whatsapp_dispatch_logs,
    public.ai_recommendation_cache
TO bot_reader;

GRANT DELETE ON public.sale_tracker TO bot_loader;

GRANT SELECT, INSERT, UPDATE ON
    public.settings,
    public.app_users,
    public.app_sessions,
    public.station_actions,
    public.whatsapp_dispatch_logs,
    public.ai_recommendation_cache
TO bot_loader;

GRANT DELETE ON public.ai_recommendation_cache TO bot_loader;

GRANT SELECT, INSERT ON public.audit_logs TO bot_loader;

GRANT USAGE, SELECT ON SEQUENCE
    public.app_users_id_seq,
    public.audit_logs_id_seq
TO bot_loader;
