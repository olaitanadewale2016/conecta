/**
 * ============================================================
 * © 2025 Diploy — a brand of Bisht Technologies Private Limited
 * ============================================================
 *
 * Idempotent startup migration — runs on every server boot.
 * Uses raw SQL with IF NOT EXISTS / ADD COLUMN IF NOT EXISTS guards
 * so it is always safe to re-run and never breaks a fresh install.
 *
 * Background: the project uses `db:push` for schema changes, which
 * means any client that did not run `db:push` after an update will
 * have a stale database.  This file self-heals those databases.
 */

import type { Pool } from "pg";
import { precheckCleanupSteps } from "./db-precheck-cleanup";
import { PROVIDER_CURRENCY_OPTIONS } from "@shared/payment-currencies";

interface MigrationStep {
  description: string;
  sql: string;
  /**
   * When true, the row count returned by the SQL is logged at INFO level
   * (only when > 0). Useful for one-shot data backfills so operators can
   * see how many legacy rows were repaired during an upgrade.
   */
  logRowCount?: boolean;
}

function addColumnIfNotExists(
  table: string,
  column: string,
  definition: string
): MigrationStep {
  return {
    description: `Add ${table}.${column}`,
    sql: `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${definition};`,
  };
}

const steps: MigrationStep[] = [
  // ────────────────────────────────────────────────────
  // Data cleanup — must run BEFORE any unique-index / FK
  // step further down so they can succeed on legacy data.
  //
  // Shared with the in-app updater precheck step
  // (see server/db-precheck-cleanup.ts) so the two paths can
  // never drift apart.
  // ────────────────────────────────────────────────────
  ...precheckCleanupSteps,

  // ────────────────────────────────────────────────────
  // campaigns
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "campaigns",
    "population_started_at",
    "TIMESTAMP"
  ),

  // ────────────────────────────────────────────────────
  // automation_edges
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "automation_edges",
    "source_handle",
    "VARCHAR"
  ),
  {
    description: "Recreate automation_edges unique constraint to include source_handle",
    sql: `
      ALTER TABLE automation_edges DROP CONSTRAINT IF EXISTS automation_edges_unique_idx;
      CREATE UNIQUE INDEX IF NOT EXISTS automation_edges_unique_handle_idx
        ON automation_edges (automation_id, source_node_id, target_node_id, COALESCE(source_handle, ''));
    `,
  },

  // ────────────────────────────────────────────────────
  // automation_executions
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "automation_executions",
    "trigger_message_id",
    "VARCHAR(200)"
  ),
  {
    description: "Create automation_executions_message_unique_idx",
    sql: `
      CREATE UNIQUE INDEX IF NOT EXISTS automation_executions_message_unique_idx
        ON automation_executions (automation_id, conversation_id, trigger_message_id);
    `,
  },

  // ────────────────────────────────────────────────────
  // channels
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "channels",
    "is_coexistence",
    "BOOLEAN DEFAULT false"
  ),
  addColumnIfNotExists(
    "channels",
    "health_status",
    "TEXT DEFAULT 'unknown'"
  ),
  addColumnIfNotExists("channels", "last_health_check", "TIMESTAMP"),
  addColumnIfNotExists(
    "channels",
    "health_details",
    "JSONB DEFAULT '{}'"
  ),
  addColumnIfNotExists(
    "channels",
    "connection_method",
    "VARCHAR(20) DEFAULT 'embedded'"
  ),

  // ────────────────────────────────────────────────────
  // conversations
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "conversations",
    "last_incoming_message_at",
    "TIMESTAMP"
  ),
  addColumnIfNotExists("conversations", "last_message_text", "TEXT"),
  addColumnIfNotExists("conversations", "chatbot_id", "VARCHAR"),
  addColumnIfNotExists("conversations", "session_id", "TEXT"),
  addColumnIfNotExists(
    "conversations",
    "unread_count",
    "INTEGER DEFAULT 0"
  ),

  // ────────────────────────────────────────────────────
  // messages
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("messages", "error_details", "JSONB"),
  addColumnIfNotExists("messages", "media_sha256", "VARCHAR(128)"),
  addColumnIfNotExists("messages", "delivered_at", "TIMESTAMP"),
  addColumnIfNotExists("messages", "read_at", "TIMESTAMP"),
  addColumnIfNotExists("messages", "error_code", "VARCHAR(50)"),
  addColumnIfNotExists("messages", "error_message", "TEXT"),
  addColumnIfNotExists("messages", "campaign_id", "VARCHAR"),

  // ────────────────────────────────────────────────────
  // users
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("users", "fcm_token", "VARCHAR(512)"),
  addColumnIfNotExists(
    "users",
    "is_email_verified",
    "BOOLEAN DEFAULT false"
  ),
  addColumnIfNotExists("users", "stripe_customer_id", "VARCHAR"),
  addColumnIfNotExists("users", "razorpay_customer_id", "VARCHAR"),
  addColumnIfNotExists("users", "paypal_customer_id", "VARCHAR"),
  addColumnIfNotExists("users", "paystack_customer_code", "VARCHAR"),
  addColumnIfNotExists("users", "mercadopago_customer_id", "VARCHAR"),

  // ────────────────────────────────────────────────────
  // plans
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("plans", "stripe_product_id", "VARCHAR"),
  addColumnIfNotExists("plans", "stripe_price_id_monthly", "VARCHAR"),
  addColumnIfNotExists("plans", "stripe_price_id_annual", "VARCHAR"),
  addColumnIfNotExists("plans", "razorpay_plan_id_monthly", "VARCHAR"),
  addColumnIfNotExists("plans", "razorpay_plan_id_annual", "VARCHAR"),
  addColumnIfNotExists("plans", "paypal_product_id", "VARCHAR"),
  addColumnIfNotExists("plans", "paypal_plan_id_monthly", "VARCHAR"),
  addColumnIfNotExists("plans", "paypal_plan_id_annual", "VARCHAR"),
  addColumnIfNotExists(
    "plans",
    "paystack_plan_code_monthly",
    "VARCHAR"
  ),
  addColumnIfNotExists(
    "plans",
    "paystack_plan_code_annual",
    "VARCHAR"
  ),
  addColumnIfNotExists(
    "plans",
    "mercadopago_plan_id_monthly",
    "VARCHAR"
  ),
  addColumnIfNotExists(
    "plans",
    "mercadopago_plan_id_annual",
    "VARCHAR"
  ),

  // ────────────────────────────────────────────────────
  // subscriptions
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "subscriptions",
    "gateway_subscription_id",
    "VARCHAR"
  ),
  addColumnIfNotExists("subscriptions", "gateway_provider", "VARCHAR"),
  addColumnIfNotExists("subscriptions", "gateway_status", "VARCHAR"),

  // Stripe checkout writes these columns immediately after creating a
  // gateway subscription. Older installs may not have them yet, which causes
  // checkout to fail after Stripe has already created the subscription.
  addColumnIfNotExists("transactions", "provider_subscription_id", "VARCHAR"),
  addColumnIfNotExists("transactions", "provider_payment_intent_id", "VARCHAR"),
  addColumnIfNotExists("transactions", "provider_setup_intent_id", "VARCHAR"),
  addColumnIfNotExists("transactions", "provider_invoice_id", "VARCHAR"),
  addColumnIfNotExists("transactions", "provider_customer_id", "VARCHAR"),

  // ────────────────────────────────────────────────────
  // message_queue
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "message_queue",
    "template_language",
    "VARCHAR(20) DEFAULT 'en_US'"
  ),
  addColumnIfNotExists("message_queue", "sent_via", "VARCHAR(20)"),
  addColumnIfNotExists("message_queue", "cost", "VARCHAR(20)"),
  addColumnIfNotExists("message_queue", "delivered_at", "TIMESTAMP"),
  addColumnIfNotExists("message_queue", "read_at", "TIMESTAMP"),

  // ────────────────────────────────────────────────────
  // ai_settings
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "ai_settings",
    "words",
    "TEXT[] DEFAULT ARRAY[]::text[]"
  ),
  // Diagnostic columns: webhook handler writes the reason any time it
  // skips an AI auto-reply, so support can answer "why isn't my bot
  // replying?" from the diagnostics endpoint without DB access.
  addColumnIfNotExists("ai_settings", "last_skip_reason", "TEXT"),
  addColumnIfNotExists(
    "ai_settings",
    "last_skip_at",
    "TIMESTAMP WITH TIME ZONE"
  ),

  // ────────────────────────────────────────────────────
  // templates
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("templates", "rejection_reason", "TEXT"),
  addColumnIfNotExists(
    "templates",
    "media_type",
    "TEXT DEFAULT 'text'"
  ),
  addColumnIfNotExists("templates", "media_url", "TEXT"),
  addColumnIfNotExists("templates", "media_handle", "TEXT"),
  addColumnIfNotExists(
    "templates",
    "carousel_cards",
    "JSONB DEFAULT '[]'"
  ),
  addColumnIfNotExists("templates", "whatsapp_template_id", "TEXT"),
  addColumnIfNotExists(
    "templates",
    "usage_count",
    "INTEGER DEFAULT 0"
  ),
  addColumnIfNotExists("templates", "header_type", "TEXT"),
  addColumnIfNotExists("templates", "body_variables", "INTEGER"),

  // ────────────────────────────────────────────────────
  // campaigns
  // ────────────────────────────────────────────────────
  addColumnIfNotExists(
    "campaigns",
    "replied_count",
    "INTEGER DEFAULT 0"
  ),

  // ────────────────────────────────────────────────────
  // contacts — multi-tenant scoping column + index + backfill
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("contacts", "tenant_id", "VARCHAR"),
  {
    description: "Create contacts_tenant_idx on contacts(tenant_id)",
    sql: `CREATE INDEX IF NOT EXISTS contacts_tenant_idx ON contacts(tenant_id);`,
  },
  {
    description:
      "Backfill contacts.tenant_id from creator (team users -> their parent, otherwise self)",
    sql: `
      UPDATE contacts c
         SET tenant_id = COALESCE(
           NULLIF(u.created_by, ''),
           u.id
         )
        FROM users u
       WHERE c.tenant_id IS NULL
         AND c.created_by IS NOT NULL
         AND c.created_by = u.id;
    `,
  },

  // ────────────────────────────────────────────────────
  // webhook_dedup — shared dedup store used when Redis is unavailable.
  // Replaces the previous in-process Map fallback so dedup remains
  // consistent across multiple server instances.
  // ────────────────────────────────────────────────────
  {
    description: "Create webhook_dedup (if not exists) for cross-instance fallback",
    sql: `
      CREATE TABLE IF NOT EXISTS webhook_dedup (
        wamid       VARCHAR(255) PRIMARY KEY,
        created_at  TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS webhook_dedup_created_at_idx
        ON webhook_dedup (created_at);
    `,
  },

  // ────────────────────────────────────────────────────
  // New tables — CREATE TABLE IF NOT EXISTS guards
  // ────────────────────────────────────────────────────
  {
    description: "Create table channel_signup_logs (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS channel_signup_logs (
        id            VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id       VARCHAR NOT NULL,
        status        VARCHAR(20) NOT NULL DEFAULT 'incomplete',
        step          VARCHAR(50) NOT NULL DEFAULT 'token_exchange',
        error_message TEXT,
        error_details JSONB,
        phone_number  TEXT,
        waba_id       TEXT,
        channel_id    VARCHAR,
        created_at    TIMESTAMP DEFAULT NOW()
      );
    `,
  },
  {
    description: "Create table client_api_keys (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS client_api_keys (
        id                    VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id               VARCHAR NOT NULL,
        channel_id            VARCHAR,
        name                  VARCHAR(100) NOT NULL,
        api_key               VARCHAR(64) NOT NULL UNIQUE,
        secret_hash           VARCHAR(256) NOT NULL,
        permissions           JSONB DEFAULT '[]',
        is_active             BOOLEAN DEFAULT true,
        last_used_at          TIMESTAMP,
        request_count         INTEGER DEFAULT 0,
        monthly_request_count INTEGER DEFAULT 0,
        monthly_reset_at      TIMESTAMP,
        created_at            TIMESTAMP DEFAULT NOW(),
        revoked_at            TIMESTAMP
      );
    `,
  },
  {
    description: "Create table client_api_usage_logs (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS client_api_usage_logs (
        id            VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        api_key_id    VARCHAR NOT NULL,
        user_id       VARCHAR NOT NULL,
        channel_id    VARCHAR,
        endpoint      VARCHAR(255) NOT NULL,
        method        VARCHAR(10) NOT NULL,
        status_code   INTEGER,
        response_time INTEGER,
        ip_address    VARCHAR(45),
        created_at    TIMESTAMP DEFAULT NOW()
      );
    `,
  },
  {
    description: "Create table client_webhooks (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS client_webhooks (
        id                 VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id            VARCHAR NOT NULL,
        channel_id         VARCHAR,
        url                TEXT NOT NULL,
        secret             VARCHAR(256),
        events             JSONB DEFAULT '[]',
        is_active          BOOLEAN DEFAULT true,
        last_triggered_at  TIMESTAMP,
        failure_count      INTEGER DEFAULT 0,
        created_at         TIMESTAMP DEFAULT NOW(),
        updated_at         TIMESTAMP DEFAULT NOW()
      );
    `,
  },
  {
    description: "Create table platform_languages (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS platform_languages (
        id           VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        code         VARCHAR(10) NOT NULL UNIQUE,
        name         VARCHAR(100) NOT NULL,
        native_name  VARCHAR(100) NOT NULL,
        icon         VARCHAR(10),
        direction    VARCHAR(3) NOT NULL DEFAULT 'ltr',
        is_enabled   BOOLEAN NOT NULL DEFAULT true,
        is_default   BOOLEAN NOT NULL DEFAULT false,
        translations JSONB DEFAULT '{}',
        sort_order   INTEGER DEFAULT 0,
        created_at   TIMESTAMP DEFAULT NOW(),
        updated_at   TIMESTAMP DEFAULT NOW()
      );
    `,
  },
  {
    description: "Repair English platform_languages row if seeded with placeholder values",
    sql: `
      UPDATE platform_languages
      SET name = 'English',
          native_name = 'English',
          icon = '🇺🇸',
          direction = 'ltr'
      WHERE code = 'en'
        AND (name = 'en' OR native_name = 'en' OR icon = 'en' OR icon IS NULL OR icon = '');
    `,
  },
  {
    description: "Remove stray sample platform_languages row",
    sql: `
      DELETE FROM platform_languages WHERE code = 'sample';
    `,
  },
  {
    description: "Create table update_runs (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS update_runs (
        id                     VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        triggered_by           VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        triggered_by_username  TEXT,
        from_version           TEXT,
        to_version             TEXT,
        status                 VARCHAR(20) NOT NULL DEFAULT 'running',
        final_message          TEXT,
        started_at             TIMESTAMP NOT NULL DEFAULT NOW(),
        finished_at            TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS update_runs_started_at_idx
        ON update_runs (started_at);
    `,
  },
  {
    description: "Create table update_run_events (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS update_run_events (
        id          SERIAL PRIMARY KEY,
        run_id      VARCHAR NOT NULL REFERENCES update_runs(id) ON DELETE CASCADE,
        step        VARCHAR(50) NOT NULL,
        status      VARCHAR(20) NOT NULL,
        message     TEXT NOT NULL,
        progress    INTEGER,
        created_at  TIMESTAMP NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS update_run_events_run_id_idx
        ON update_run_events (run_id, id);
    `,
  },
  // ────────────────────────────────────────────────────
  // panel_config — public_origin column captured from real HTTP traffic
  // (used to build absolute URLs in notification emails). Auto-detected,
  // never hardcoded. See server/services/public-origin.ts.
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("panel_config", "public_origin", "TEXT"),

  // ────────────────────────────────────────────────────
  // payment_providers — backfill empty supported_currencies
  // for legacy rows that were saved by an older version of
  // Gateway Settings which always shipped `supportedCurrencies: []`.
  // Only fills rows that are currently empty/null; never overwrites
  // a list the operator has explicitly chosen.
  // ────────────────────────────────────────────────────
  ...Object.entries(PROVIDER_CURRENCY_OPTIONS).map(([key, currencies]) => ({
    description: `Backfill payment_providers.supported_currencies for ${key} (when empty)`,
    sql: `
      UPDATE payment_providers
         SET supported_currencies = '${JSON.stringify(currencies)}'::jsonb
       WHERE provider_key = '${key}'
         AND (
           supported_currencies IS NULL
           OR jsonb_typeof(supported_currencies) <> 'array'
           OR jsonb_array_length(supported_currencies) = 0
         );
    `,
  })),

  // ────────────────────────────────────────────────────
  // payment_providers — backfill missing config.isLive flag
  // for legacy rows created before the Live/Test toggle existed.
  //
  // Webhook signature verification now branches strictly on
  // config.isLive, so any row that has live API credentials but
  // no isLive field would silently be treated as Test mode after
  // upgrade and reject Live webhook events. Mark those rows as
  // Live so existing Live deployments keep working untouched.
  //
  // Idempotent: only runs on rows where the key is absent. New
  // rows always get the flag from the admin form.
  // ────────────────────────────────────────────────────
  {
    description:
      "Backfill payment_providers.config.isLive=true for legacy rows with live API credentials",
    logRowCount: true,
    sql: `
      UPDATE payment_providers
         SET config = COALESCE(config, '{}'::jsonb)
                      || jsonb_build_object('isLive', true)
       WHERE config IS NOT NULL
         AND NOT (config ? 'isLive')
         AND (
           COALESCE(NULLIF(config->>'apiKey', ''), '') <> ''
           OR COALESCE(NULLIF(config->>'apiSecret', ''), '') <> ''
         );
    `,
  },

  {
    description:
      "Create table whatsapp_business_accounts_config (if not exists)",
    sql: `
      CREATE TABLE IF NOT EXISTS whatsapp_business_accounts_config (
        id         VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        app_id     TEXT NOT NULL,
        app_secret TEXT NOT NULL,
        config_id  TEXT NOT NULL,
        created_by VARCHAR DEFAULT '',
        is_active  BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `,
  },

  // ────────────────────────────────────────────────────
  // Convert every legacy `TIMESTAMP WITHOUT TIME ZONE` column in the
  // public schema to `TIMESTAMPTZ`, interpreting the existing wall-clock
  // value as UTC (the server has always run in UTC).
  //
  // This fixes the dashboard-time-drift bug where rows stored as naive
  // timestamps were sent to the browser without an offset, causing
  // `new Date(...)` to interpret them in the browser's local timezone.
  //
  // Idempotent: once a column is already `timestamp with time zone` it
  // is excluded from the loop. The session.expire column is excluded
  // because it is owned by `connect-pg-simple`, which expects
  // `TIMESTAMP(6) WITHOUT TIME ZONE`.
  // ────────────────────────────────────────────────────
  {
    description:
      "Convert all naive timestamp columns to timestamptz (interpret existing values as UTC)",
    sql: `
      DO $$
      DECLARE
        r RECORD;
      BEGIN
        FOR r IN
          SELECT table_name, column_name
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND data_type = 'timestamp without time zone'
            AND NOT (table_name = 'session' AND column_name = 'expire')
        LOOP
          EXECUTE format(
            'ALTER TABLE %I ALTER COLUMN %I TYPE timestamptz USING %I AT TIME ZONE ''UTC''',
            r.table_name, r.column_name, r.column_name
          );
        END LOOP;
      END$$;
    `,
  },
  // ────────────────────────────────────────────────────
  // channels.transport_provider + Status Studio tables
  // ────────────────────────────────────────────────────
  addColumnIfNotExists("channels", "transport_provider", "VARCHAR(24) DEFAULT 'inherit'"),
  {
    description: "Ensure panel_config currency/country defaults are NGN/NG",
    sql: `
      ALTER TABLE panel_config ALTER COLUMN currency SET DEFAULT 'NGN';
      ALTER TABLE panel_config ALTER COLUMN country SET DEFAULT 'NG';
    `,
  },
  {
    description: "Create status_provider_settings table (global WhatsApp engine toggle + safety limits)",
    sql: `
      CREATE TABLE IF NOT EXISTS status_provider_settings (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        active_provider VARCHAR(24) NOT NULL DEFAULT 'baileys',
        base_url TEXT DEFAULT '',
        api_key TEXT DEFAULT '',
        webhook_secret TEXT DEFAULT '',
        allow_per_channel_override BOOLEAN NOT NULL DEFAULT true,
        enable_warmup_mode BOOLEAN NOT NULL DEFAULT true,
        enable_typing_simulation BOOLEAN NOT NULL DEFAULT true,
        enable_scheduling_jitter BOOLEAN NOT NULL DEFAULT true,
        max_daily_status_posts_per_user INTEGER NOT NULL DEFAULT 12,
        max_daily_messages_per_session INTEGER NOT NULL DEFAULT 400,
        min_status_interval_minutes INTEGER NOT NULL DEFAULT 30,
        campaign_send_delay_min_ms INTEGER NOT NULL DEFAULT 3500,
        campaign_send_delay_max_ms INTEGER NOT NULL DEFAULT 8500,
        cooldown_every_n_messages INTEGER NOT NULL DEFAULT 20,
        cooldown_pause_seconds INTEGER NOT NULL DEFAULT 45,
        quiet_hours_start VARCHAR(5) DEFAULT '22:30',
        quiet_hours_end VARCHAR(5) DEFAULT '06:00',
        is_enabled BOOLEAN NOT NULL DEFAULT true,
        updated_by VARCHAR,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `,
  },
  {
    description: "Create whatsapp_sessions table (QR-paired Baileys/Evolution/WAHA sessions)",
    sql: `
      CREATE TABLE IF NOT EXISTS whatsapp_sessions (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        channel_id VARCHAR REFERENCES channels(id) ON DELETE SET NULL,
        provider_type VARCHAR(24) NOT NULL DEFAULT 'baileys',
        instance_name VARCHAR(120) NOT NULL UNIQUE,
        label VARCHAR(120) DEFAULT 'My WhatsApp',
        phone_number VARCHAR(40),
        status VARCHAR(24) NOT NULL DEFAULT 'disconnected',
        qr_code TEXT,
        auth_state_encrypted TEXT,
        first_connected_at TIMESTAMPTZ,
        last_qr_at TIMESTAMPTZ,
        last_connected_at TIMESTAMPTZ,
        last_error TEXT,
        daily_messages_sent INTEGER NOT NULL DEFAULT 0,
        daily_statuses_sent INTEGER NOT NULL DEFAULT 0,
        daily_reset_date VARCHAR(10),
        consecutive_errors INTEGER NOT NULL DEFAULT 0,
        paused_until TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS whatsapp_sessions_user_idx ON whatsapp_sessions(user_id);
      CREATE INDEX IF NOT EXISTS whatsapp_sessions_channel_idx ON whatsapp_sessions(channel_id);
    `,
  },
  addColumnIfNotExists("whatsapp_sessions", "throttled_until", "TIMESTAMPTZ"),
  addColumnIfNotExists("whatsapp_sessions", "last_status_posted_at", "TIMESTAMPTZ"),
  addColumnIfNotExists("whatsapp_sessions", "engagement_replies_count", "INTEGER NOT NULL DEFAULT 0"),
  {
    description: "Create status_series table (recurring AI Bible verse & custom status series)",
    sql: `
      CREATE TABLE IF NOT EXISTS status_series (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id VARCHAR REFERENCES whatsapp_sessions(id) ON DELETE SET NULL,
        name VARCHAR(140) NOT NULL,
        category VARCHAR(32) NOT NULL DEFAULT 'bible_bilingual',
        is_active BOOLEAN NOT NULL DEFAULT true,
        posts_per_day INTEGER NOT NULL DEFAULT 3,
        schedule_mode VARCHAR(20) NOT NULL DEFAULT 'even_window',
        window_start VARCHAR(5) NOT NULL DEFAULT '07:00',
        window_end VARCHAR(5) NOT NULL DEFAULT '21:00',
        fixed_times JSONB DEFAULT '[]'::jsonb,
        timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Lagos',
        active_days JSONB DEFAULT '[0,1,2,3,4,5,6]'::jsonb,
        content_config JSONB DEFAULT '{}'::jsonb,
        last_generated_ref TEXT,
        last_run_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS status_series_user_idx ON status_series(user_id);
      CREATE INDEX IF NOT EXISTS status_series_active_idx ON status_series(is_active);
    `,
  },
  {
    description: "Create status_posts table (scheduled, manual, AI queue & history)",
    sql: `
      CREATE TABLE IF NOT EXISTS status_posts (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id VARCHAR REFERENCES whatsapp_sessions(id) ON DELETE SET NULL,
        series_id VARCHAR REFERENCES status_series(id) ON DELETE SET NULL,
        source VARCHAR(24) NOT NULL DEFAULT 'manual',
        content_text TEXT NOT NULL,
        reference_key TEXT,
        content_hash VARCHAR(64),
        media_type VARCHAR(16) NOT NULL DEFAULT 'text',
        media_url TEXT,
        background_color VARCHAR(16) DEFAULT '#075E54',
        font_style INTEGER NOT NULL DEFAULT 1,
        scheduled_for TIMESTAMPTZ,
        posted_at TIMESTAMPTZ,
        status VARCHAR(20) NOT NULL DEFAULT 'draft',
        provider_used VARCHAR(24),
        provider_message_id TEXT,
        error_message TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        slot_date VARCHAR(10),
        slot_index INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS status_posts_user_idx ON status_posts(user_id);
      CREATE INDEX IF NOT EXISTS status_posts_schedule_idx ON status_posts(status, scheduled_for);
      CREATE INDEX IF NOT EXISTS status_posts_series_date_idx ON status_posts(series_id, slot_date);
      CREATE INDEX IF NOT EXISTS status_posts_ref_idx ON status_posts(series_id, reference_key);
    `,
  },
];

/**
 * Query existing columns across all tables we intend to alter so we can
 * report what was actually added vs already present.
 */
async function getExistingColumns(
  client: Awaited<ReturnType<Pool["connect"]>>
): Promise<Set<string>> {
  const { rows } = await client.query<{ key: string }>(`
    SELECT table_name || '.' || column_name AS key
    FROM information_schema.columns
    WHERE table_schema = 'public'
  `);
  return new Set(rows.map((r) => r.key));
}

async function getExistingTables(
  client: Awaited<ReturnType<Pool["connect"]>>
): Promise<Set<string>> {
  const { rows } = await client.query<{ table_name: string }>(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  return new Set(rows.map((r) => r.table_name));
}

export async function runStartupMigration(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    const beforeColumns = await getExistingColumns(client);
    const beforeTables = await getExistingTables(client);

    const errors: string[] = [];

    for (const step of steps) {
      try {
        const result = await client.query(step.sql);
        if (step.logRowCount && result.rowCount && result.rowCount > 0) {
          console.log(
            `[startup-migration] ${step.description} — patched ${result.rowCount} row(s).`
          );
        }
      } catch (err: any) {
        errors.push(
          `[startup-migration] FAILED — ${step.description}: ${err.message}`
        );
      }
    }

    if (errors.length > 0) {
      for (const e of errors) {
        console.error(e);
      }
      throw new Error(
        `Startup migration encountered ${errors.length} error(s). See logs above.`
      );
    }

    const afterColumns = await getExistingColumns(client);
    const afterTables = await getExistingTables(client);

    const addedColumns = [...afterColumns].filter(
      (c) => !beforeColumns.has(c)
    );
    const addedTables = [...afterTables].filter(
      (t) => !beforeTables.has(t)
    );

    if (addedColumns.length === 0 && addedTables.length === 0) {
      console.log("[startup-migration] All schema checks passed — database is up to date.");
    } else {
      if (addedTables.length > 0) {
        console.log(
          `[startup-migration] Created ${addedTables.length} new table(s): ${addedTables.join(", ")}`
        );
      }
      if (addedColumns.length > 0) {
        console.log(
          `[startup-migration] Added ${addedColumns.length} missing column(s): ${addedColumns.join(", ")}`
        );
      }
    }

    // Sync superadmin login credentials from environment variables on boot when provided
    const envSuperUsername = process.env.SUPERADMIN_USERNAME?.trim();
    const envSuperEmail = process.env.SUPERADMIN_EMAIL?.trim();
    const envSuperPassword = process.env.SUPERADMIN_PASSWORD?.trim();
    if (envSuperUsername || envSuperEmail || envSuperPassword) {
      try {
        const bcrypt = (await import("bcryptjs")).default;
        const existingSuper = await client.query(
          `SELECT id, username, email FROM users WHERE role = 'superadmin' AND username != 'demoadmin' ORDER BY created_at ASC LIMIT 1`
        );
        if (existingSuper.rows.length > 0) {
          const targetId = existingSuper.rows[0].id;
          const sets: string[] = [];
          const vals: any[] = [];
          let idx = 1;
          if (envSuperUsername) {
            sets.push(`username = $${idx++}`);
            vals.push(envSuperUsername);
          }
          if (envSuperEmail) {
            sets.push(`email = $${idx++}`);
            vals.push(envSuperEmail);
          }
          if (envSuperPassword) {
            const hashed = await bcrypt.hash(envSuperPassword, 10);
            sets.push(`password = $${idx++}`);
            vals.push(hashed);
          }
          sets.push(`is_email_verified = true`);
          sets.push(`status = 'active'`);
          vals.push(targetId);
          await client.query(
            `UPDATE users SET ${sets.join(", ")} WHERE id = $${idx}`,
            vals
          );
          console.log("[startup-migration] Superadmin credentials synced from environment variables.");
        } else if (envSuperPassword) {
          const hashed = await bcrypt.hash(envSuperPassword, 10);
          await client.query(
            `INSERT INTO users (username, email, password, first_name, last_name, role, status, is_email_verified)
             VALUES ($1, $2, $3, 'Super', 'Admin', 'superadmin', 'active', true)`,
            [
              envSuperUsername || "superadmin",
              envSuperEmail || "superadmin@conecta.app",
              hashed,
            ]
          );
          console.log("[startup-migration] Superadmin user created from environment variables.");
        }
      } catch (saErr: any) {
        console.warn("[startup-migration] Superadmin env sync skipped:", saErr?.message);
      }
    }
  } finally {
    client.release();
  }
}
