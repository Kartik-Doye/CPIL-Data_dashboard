import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import {
  generateForecast,
  generateStateForecasts,
  PersistedForecastErrors,
  clearWalkForwardCache,
} from './src/engine/forecasting.js';
import {
  ensureAndLoadHolidayCalendarExcel,
  uploadHolidayCalendarBuffer,
  getHolidayCalendarSummary,
  HOLIDAY_EXCEL_PATH,
} from './src/engine/festivalCalendar.js';
import {
  runComprehensiveAnalysis,
  simulateWhatIf,
} from './src/engine/dataAnalysis.js';
import {
  getDailyView,
  getStatePeriodView,
  getTMPeriodView,
  getTypePeriodView,
  getExceptionsView,
  getDataStatusView,
  normalizeStateCode,
} from './src/engine/analyticsViews.js';
import { query, queryLoader, isLoaderConfigured, testDbConnection, getDbAuditReport, getDbConnectionDetails, closeDbPools } from './src/engine/db.js';
import { escapeCsvCell } from './src/engine/formatting.js';
import { IngestionVerdict, StationFieldNote, StationMonthlySales, StationRecord, TmGamificationEntry } from './src/types.js';
import {
  sendExecutiveBriefing,
  sendWeeklyExecutiveDigest,
  buildStationWorkbook,
  isEmailConfigured,
  getEmailConfigStatus,
  saveRuntimeEmailConfig,
} from './src/engine/emailReport.js';
import { buildExecutivePdfBuffer } from './src/engine/pdfReport.js';
import http from 'http';
import cron from 'node-cron';
import {
  getWhatsAppStatus,
  getWhatsAppAuditLog,
  loadWhatsAppDispatchLogsFromDb,
  sendWhatsAppMessage,
  parseRecipientNumbers,
  buildExecutiveWhatsAppMessage,
  buildTankerDispatchWhatsAppMessage,
  setWhatsAppInboundHandler,
  isMetaCloudApiConfigured,
  verifyMetaWebhookSignature,
  processCloudWebhookPayload,
} from './src/engine/whatsappService.js';
import { buildTmPersonalizedWhatsAppBrief } from './src/engine/whatsappBriefing.js';
import {
  handleInboundWhatsAppMessage,
  loadStationFieldNotesForEmail,
} from './src/engine/whatsappInbound.js';
import { recommendTanker, parseTankCapacityLitres } from './src/engine/tanker.js';
import { computeNetworkDowMultipliers, predictStation7dAndDryOut } from './src/engine/stationForecast.js';
import { analyzeRspElasticity } from './src/engine/rspElasticity.js';
import {
  computeWeeklyExecutiveDigest,
  buildWeeklyWhatsAppDigest,
  buildWeeklyBoardWorkbookBuffer,
} from './src/engine/weeklyDigest.js';
import {
  generateExecutiveRecommendations,
  getAiAdvisorConfigStatus,
  saveAiAdvisorRuntimeConfig,
  scheduleAutoRecommendationWarmup,
  type AiProviderChoice,
} from './src/engine/recommendationAdvisor.js';
import { buildRecommendationEvidencePack } from './src/engine/recommendationEvidence.js';
import {
  reconcileActionLedger,
  loadActionLedgerSummary,
  createPgActionLedgerStore,
} from './src/engine/actionLedger.js';
import {
  computeNetContributionAndCashRisk,
  type PriorDayPaymentPoint,
} from './src/engine/unitEconomics.js';
import { buildMorningStories } from './src/engine/morningStories.js';
import {
  computeTmGamification,
  loadTmRankSnapshotsHistory,
  mergeTmHistoryWithDerivedTargets,
  persistTmRankSnapshots,
  type TmDailyHistoryPoint,
} from './src/engine/tmGamification.js';
import {
  buildIngestionVerdict,
  loadVerdictContextFromDb,
  formatIngestionVerdictWhatsApp,
} from './src/engine/ingestionVerdict.js';
import {
  loadTmTargetDailyFromFile,
  uploadTmTargetDailyBuffer,
  invalidateTmTargetDailyCache,
  TmTargetDailySummary,
} from './src/engine/tmTargetDaily.js';
import {
  initWhatsAppAutomation,
  stopWhatsAppAutomation,
  getCurrentIstDateAndMinutes,
  parseCronDailySlots,
} from './src/engine/whatsappAutomation.js';
import {
  previewSalesWorkbookBuffer,
  ingestSalesWorkbookBuffer,
} from './src/engine/salesIngest.js';
import {
  APP_BASE_URL,
  APP_NAME,
  APP_REQUEST_BODY_LIMIT,
  APP_TIMEZONE,
  CRON_ENABLED,
  EMAIL_CRON_EXPRESSION,
  EMAIL_SCHEDULE_LABEL,
  EMAIL_SEND_COOLDOWN_SECONDS,
  LEARNING_REFRESH_INTERVAL_MS,
  PORT,
  PRODUCT_CONFIG,
  TELEMETRY_CACHE_DURATION_MS,
  TRUST_PROXY,
  WHATSAPP_CLOUD_VERIFY_TOKEN,
  WHATSAPP_SEND_COOLDOWN_SECONDS,
} from './src/engine/config.js';
import {
  ALL_USER_ROLES,
  attachSessionMiddleware,
  changeOwnPassword,
  clearAuthCookie,
  createUserByAdmin,
  ensureBootstrapAdminUser,
  isDbAuthMigrated,
  isTrustedOriginHeader,
  listAuditLogs,
  listUsersForAdmin,
  loginWithPassword,
  recordAuditLog,
  requireAuth,
  requireCsrf,
  requireRole,
  revokeSession,
  setAuthCookie,
  updateUserByAdmin,
  type AuthenticatedUser,
  type UserRole,
} from './src/engine/authService.js';
import {
  canUserAccessStation,
  scopeRecommendationsForUser,
  scopeTelemetryForUser,
} from './src/engine/rbacScoping.js';
import {
  compressionMiddleware,
  createRateLimiter,
  errorHandlerMiddleware,
  securityHeadersMiddleware,
} from './src/engine/httpSecurity.js';
import { logError, logInfo, requestLoggerMiddleware } from './src/engine/logger.js';
import {
  flushPendingSettingsWrites,
  getSettingSync,
  loadAppSettingWithMeta,
  saveAppSettingWithMeta,
  scrubLegacyPlaintextDiskSecrets,
  setSettingFireAndForget,
  SettingsVersionConflictError,
} from './src/engine/runtimeSettingsStore.js';
import { callWhatsAppWorker, isWorkerClientMode } from './src/engine/whatsappWorkerBridge.js';
import { resolveProjectRoot } from './src/engine/projectRoot.js';

const PROJECT_ROOT = resolveProjectRoot(import.meta.url);

export const app = express();
export const server = http.createServer(app);
const isTestNoAutoStart =
  process.env.NODE_ENV === 'test' || process.env.GO_GAS_NO_AUTO_LISTEN === 'true';

app.disable('x-powered-by');
if (TRUST_PROXY === 'true') {
  app.set('trust proxy', true);
} else if (TRUST_PROXY === 'loopback') {
  app.set('trust proxy', 'loopback');
} else if (/^\d+$/.test(TRUST_PROXY)) {
  app.set('trust proxy', Number(TRUST_PROXY));
}

app.use(securityHeadersMiddleware);
app.use(compressionMiddleware);
app.use(
  express.json({
    limit: APP_REQUEST_BODY_LIMIT,
    verify: (req, _res, buf) => {
      if (req.url?.startsWith('/api/webhooks/')) {
        (req as any).rawBody = buf;
      }
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: APP_REQUEST_BODY_LIMIT }));
app.use(attachSessionMiddleware);
app.use(requestLoggerMiddleware);

setWhatsAppInboundHandler(async (input) => {
  const result = await handleInboundWhatsAppMessage(input);
  if (result.mutatedDb) {
    invalidateAllTelemetryCaches();
  }
  return result;
});

if (!isTestNoAutoStart) {
  initWhatsAppAutomation(
    app,
    server,
    async () => {
      const telemetry = await getTelemetryData(true);
      if (!telemetry) throw new Error('PostgreSQL telemetry is unavailable; the scheduled briefing was not sent.');
      return buildExecutiveWhatsAppMessage(telemetry);
    },
    async () => {
      try {
        const tmDirectory = await loadAppSetting<{
          contacts?: Record<string, string>;
          autoSendDaily?: boolean;
          autoOnlyBelowTarget?: boolean;
        }>('tm_whatsapp_contacts', { contacts: {}, autoSendDaily: false, autoOnlyBelowTarget: true });
        if (!tmDirectory?.autoSendDaily || !tmDirectory.contacts) return;

        const telemetry = await getTelemetryData(false);
        if (!telemetry?.all_stations) return;
        const periodLabel = telemetry.tm_target_meta?.period_label || 'Monthly Daily Target';
        const tmSummaries = new Map<string, any>(
          (telemetry.tm_summary || []).map((t: any) => [t.tm, t]),
        );
        const gamificationByTm = new Map<string, TmGamificationEntry>(
          (telemetry.tm_gamification?.entries || []).map((e: TmGamificationEntry) => [
            e.tm.trim().toLowerCase(),
            e,
          ]),
        );

        for (const [tmName, rawPhone] of Object.entries(tmDirectory.contacts)) {
          const phones = parseRecipientNumbers(rawPhone);
          if (phones.length === 0) continue;
          const summary = tmSummaries.get(tmName);
          if (
            tmDirectory.autoOnlyBelowTarget &&
            summary &&
            (!summary.daily_target || summary.total_sale_qty >= summary.daily_target)
          ) {
            continue;
          }
          const brief = buildTmPersonalizedWhatsAppBrief(
            tmName,
            telemetry.all_stations,
            telemetry.date,
            periodLabel,
            gamificationByTm.get(tmName.trim().toLowerCase()),
          );
          await sendWhatsAppMessage('briefing', brief, [phones[0]]);
          await new Promise((r) => setTimeout(r, 1500));
        }
      } catch (err: any) {
        console.warn(`[TM WHATSAPP AUTO] Post-schedule TM action card dispatch warning: ${err.message}`);
      }
    },
  );
}

const MAX_TELEMETRY_DATE_CACHE = 30;
const telemetryCacheByDate = new Map<string, { data: any; loadedAt: number }>();
let latestTelemetryDateKey = '';

function invalidateAllTelemetryCaches(): void {
  telemetryCacheByDate.clear();
  latestTelemetryDateKey = '';
}

function getLatestCachedDate(): string | undefined {
  if (latestTelemetryDateKey && telemetryCacheByDate.has(latestTelemetryDateKey)) {
    return telemetryCacheByDate.get(latestTelemetryDateKey)?.data?.date || latestTelemetryDateKey;
  }
  return undefined;
}

function setTelemetryCacheEntry(dateKey: string, data: any, isDefaultLatest: boolean): void {
  if (telemetryCacheByDate.has(dateKey)) {
    telemetryCacheByDate.delete(dateKey);
  }
  telemetryCacheByDate.set(dateKey, { data, loadedAt: Date.now() });
  while (telemetryCacheByDate.size > MAX_TELEMETRY_DATE_CACHE) {
    const oldestKey = telemetryCacheByDate.keys().next().value;
    if (!oldestKey) break;
    telemetryCacheByDate.delete(oldestKey);
    if (latestTelemetryDateKey === oldestKey) latestTelemetryDateKey = '';
  }
  if (isDefaultLatest) {
    latestTelemetryDateKey = dateKey;
  }
}

let emailSendInProgress = false;
let lastEmailSentAt = 0;
let whatsappSendInProgress = false;
let lastWhatsAppSentAt = 0;

export async function loadAppSetting<T = any>(key: string, defaultValue: T): Promise<T> {
  const meta = await loadAppSettingWithMeta<T>(key, defaultValue, key === 'station_action_tracker');
  return meta.value;
}

export async function saveAppSetting<T = any>(key: string, value: T, updatedBy = 'system'): Promise<void> {
  await saveAppSettingWithMeta(key, value, { updatedBy });
}

async function loadStationActionsForDate(saleDate: string): Promise<Record<string, StationActionRecord>> {
  const result: Record<string, StationActionRecord> = {};
  const legacyStore = await loadAppSetting<Record<string, Record<string, StationActionRecord>>>(
    'station_action_tracker',
    {},
  );
  const legacyDay = legacyStore[saleDate] || {};
  for (const [erp, entry] of Object.entries(legacyDay)) {
    result[erp.trim().toUpperCase()] = {
      status: entry.status,
      note: entry.note,
      updatedAt: entry.updatedAt,
      version: entry.version ?? 1,
      updatedBy: entry.updatedBy,
    };
  }
  try {
    const rows = await query<{
      erp_code: string;
      status: StationActionRecord['status'];
      note: string;
      version: number;
      updated_by: string | null;
      updated_at: string;
    }>(
      `SELECT erp_code, status, note, version, updated_by, updated_at
       FROM public.station_actions
       WHERE sale_date = $1::date`,
      [saleDate],
    );
    for (const r of rows) {
      result[r.erp_code.trim().toUpperCase()] = {
        status: r.status,
        note: r.note || '',
        version: Number(r.version || 1),
        updatedBy: r.updated_by || undefined,
        updatedAt: r.updated_at,
      };
    }
  } catch {
    // Table optional / fallback to legacy store
  }
  return result;
}

let lastLoggedDbLoadKey = '';

async function loadFromDatabase(requestedDate?: string): Promise<any | null> {
  const dbConnection = getDbConnectionDetails();

  try {
    // Load ALL historical dates present in PostgreSQL sale_tracker (no artificial day-window truncation)
    const historyRows = await query(`
      SELECT 
        sale_date::text as date,
        SUM(sale_qty)::float as sale_qty,
        SUM(COALESCE(net_total_collection, collection))::float as collection,
        SUM(COALESCE(paytm, 0))::float as paytm_collection,
        SUM(COALESCE(net_cash_collection, 0))::float as cash_collection,
        (
          SUM(CASE WHEN sale_qty > 0 AND COALESCE(new_rate, erp_rate, 0) > 0 THEN sale_qty * COALESCE(new_rate, erp_rate) ELSE 0 END)::float
          / NULLIF(SUM(CASE WHEN sale_qty > 0 AND COALESCE(new_rate, erp_rate, 0) > 0 THEN sale_qty ELSE 0 END), 0)::float
        ) as nominal_rsp,
        COUNT(DISTINCT erp_code)::int as active_stations,
        COUNT(CASE WHEN sale_qty = 0 THEN 1 END)::int as zero_sale_count
      FROM sale_tracker
      GROUP BY sale_date
      ORDER BY sale_date ASC
    `);

    if (!historyRows || historyRows.length === 0) {
      console.warn('[DATABASE] Connection successful, but table "sale_tracker" is empty. Check if you loaded data using "npm run load-sales".');
      return null;
    }

    const availableDates = historyRows.map((hr: any) => hr.date.slice(0, 10)).sort().reverse();
    const maxDate = availableDates[0];
    const activeDate = requestedDate && availableDates.includes(requestedDate) ? requestedDate : maxDate;
    const shouldLogDbLoad = `${activeDate}:${historyRows.length}` !== lastLoggedDbLoadKey;
    if (shouldLogDbLoad) {
      console.log(`[DATABASE] Success! Found ${historyRows.length} days of history in PostgreSQL (active date: ${activeDate}).`);
    }

    const recent7dStationRows = await query<{ erp_code: string; date: string; sale_qty: number; paytm: number; collection: number }>(`
      SELECT
        erp_code,
        sale_date::text AS date,
        SUM(sale_qty)::float AS sale_qty,
        SUM(COALESCE(paytm, 0))::float AS paytm,
        SUM(COALESCE(net_total_collection, collection, 0))::float AS collection
      FROM sale_tracker
      WHERE sale_date IN (
        SELECT DISTINCT sale_date
        FROM sale_tracker
        WHERE sale_date <= $1::date
        ORDER BY sale_date DESC
        LIMIT 7
      )
      GROUP BY erp_code, sale_date
      ORDER BY sale_date ASC, erp_code ASC
    `, [activeDate]);
    const recent7dDates = [...new Set(recent7dStationRows.map((row) => row.date.slice(0, 10)))].sort();
    const previousDate = recent7dDates.filter((d) => d < activeDate).at(-1) ?? null;
    const recent7dByStation = new Map<string, Array<{ date: string; sale_qty: number; paytm: number; collection: number }>>();
    for (const row of recent7dStationRows) {
      const code = row.erp_code;
      const list = recent7dByStation.get(code) ?? [];
      list.push({
        date: row.date.slice(0, 10),
        sale_qty: Number(row.sale_qty) || 0,
        paytm: Number(row.paytm) || 0,
        collection: Number(row.collection) || 0,
      });
      recent7dByStation.set(code, list);
    }

    const monthlySalesRows = await query(`
      SELECT
        erp_code,
        DATE_TRUNC('month', sale_date)::date::text AS month,
        SUM(sale_qty)::float AS sale_qty,
        COUNT(DISTINCT sale_date)::int AS reporting_days
      FROM sale_tracker
      WHERE sale_date <= $1::date
      GROUP BY erp_code, DATE_TRUNC('month', sale_date)
      ORDER BY month ASC, erp_code ASC
    `, [activeDate]);

    const stationMappingTable = await query<{ mapping_available: boolean }>(
      "SELECT to_regclass('public.station_contact_mapping') IS NOT NULL AS mapping_available",
    );
    const hasStationContactMapping = Boolean(stationMappingTable[0]?.mapping_available);
    if (!hasStationContactMapping) {
      console.info('[DATABASE] Station/TM mapping table is not installed; using the current sale_tracker names and TM values.');
    }

    const stateHistoryRows = await query<{ state: string; date: string; sale_qty: number; nominal_rsp?: number }>(`
      SELECT
        CASE 
          WHEN UPPER(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state))) IN ('ELANGO R', 'ELANGO') THEN 'TN'
          WHEN UPPER(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state))) = 'KKA' THEN 'KA'
          WHEN UPPER(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state))) = 'KAR' THEN 'KA'
          WHEN UPPER(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state))) = 'MS' THEN 'MH'
          WHEN UPPER(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state))) = 'AP' THEN 'TG'
          WHEN UPPER(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state))) = 'RAJ' THEN 'RJ'
          ELSE COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state)
        END AS state,
        s.sale_date::text AS date,
        SUM(s.sale_qty)::float AS sale_qty,
        (
          SUM(CASE WHEN s.sale_qty > 0 AND COALESCE(s.new_rate, s.erp_rate, 0) > 0 THEN s.sale_qty * COALESCE(s.new_rate, s.erp_rate) ELSE 0 END)::float
          / NULLIF(SUM(CASE WHEN s.sale_qty > 0 AND COALESCE(s.new_rate, s.erp_rate, 0) > 0 THEN s.sale_qty ELSE 0 END), 0)::float
        ) AS nominal_rsp
      FROM sale_tracker s
      ${hasStationContactMapping
    ? `LEFT JOIN public.station_contact_mapping cm ON UPPER(TRIM(cm.erp_code)) = UPPER(TRIM(s.erp_code))
      LEFT JOIN state_map m ON UPPER(TRIM(COALESCE(NULLIF(TRIM(cm.state), ''), s.state))) = UPPER(TRIM(m.from_state))`
    : 'LEFT JOIN state_map m ON UPPER(TRIM(s.state)) = UPPER(TRIM(m.from_state))'}
      WHERE NULLIF(TRIM(COALESCE(m.to_state, ${hasStationContactMapping ? "NULLIF(TRIM(cm.state), ''), " : ''}s.state)), '') IS NOT NULL
        AND s.sale_date <= $1::date
      GROUP BY 1, s.sale_date
      ORDER BY 1, s.sale_date
    `, [activeDate]);

    const zeroStreakRows = await query<{
      erp_code: string;
      last_active_date: string | null;
      streak_days: number;
      prior_active_burn: number;
    }>(`
      WITH zero_today AS (
        SELECT DISTINCT erp_code
        FROM sale_tracker
        WHERE sale_date = $1::date AND COALESCE(sale_qty, 0) = 0
      ),
      last_pos AS (
        SELECT z.erp_code, MAX(s.sale_date) AS last_active_date
        FROM zero_today z
        LEFT JOIN sale_tracker s
          ON s.erp_code = z.erp_code AND s.sale_date < $1::date AND s.sale_qty > 0
        GROUP BY z.erp_code
      )
      SELECT
        lp.erp_code,
        lp.last_active_date::text AS last_active_date,
        GREATEST(1, (
          SELECT COUNT(DISTINCT st.sale_date)::int
          FROM sale_tracker st
          WHERE st.erp_code = lp.erp_code
            AND st.sale_date <= $1::date
            AND (lp.last_active_date IS NULL OR st.sale_date > lp.last_active_date)
        )) AS streak_days,
        COALESCE((
          SELECT AVG(sub.sale_qty)::float
          FROM (
            SELECT s2.sale_qty
            FROM sale_tracker s2
            WHERE s2.erp_code = lp.erp_code
              AND s2.sale_date < $1::date
              AND s2.sale_qty > 0
            ORDER BY s2.sale_date DESC
            LIMIT 7
          ) sub
        ), 0)::float AS prior_active_burn
      FROM last_pos lp
    `, [activeDate]);
    const zeroStreakByErp = new Map(
      zeroStreakRows.map((zr) => [
        String(zr.erp_code || '').trim().toUpperCase(),
        {
          lastActiveDate: zr.last_active_date ? zr.last_active_date.slice(0, 10) : null,
          streakDays: Math.max(1, Number(zr.streak_days) || 1),
          priorActiveBurn: Number(zr.prior_active_burn) || 0,
        },
      ]),
    );

    const latestStations = await query(`
      SELECT 
        s.erp_code,
        ${hasStationContactMapping
    ? "COALESCE(NULLIF(TRIM(cm.alds_name), ''), s.alds_name)"
    : 's.alds_name'} AS alds_name,
        ${hasStationContactMapping
    ? "COALESCE(m.to_state, NULLIF(TRIM(cm.state), ''), s.state)"
    : 'COALESCE(m.to_state, s.state)'} AS state,
        ${hasStationContactMapping
    ? "COALESCE(NULLIF(TRIM(cm.tm), ''), NULLIF(TRIM(s.tm), ''), 'No TM')"
    : "COALESCE(NULLIF(TRIM(s.tm), ''), 'No TM')"} AS tm,
        COALESCE(NULLIF(TRIM(s.coordinator), ''), 'Unassigned') as coordinator,
        COALESCE(NULLIF(TRIM(s.type), ''), 'LOCO') as type,
        s.tank_cap,
        s.sale_qty::float as sale_qty,
        s.collection::float as collection,
        s.new_rate::float as new_rate,
        s.other::float as other,
        s.diff::float as diff,
        s.erp_rate::float as erp_rate,
        s.ret_test_cal::float as ret_test_cal,
        s.free_sale_litres::float as free_sale_litres,
        s.free_sale_rupees::float as free_sale_rupees,
        s.scheme::float as scheme,
        s.paytm::float as paytm,
        s.net_cash_collection::float as net_cash_collection,
        s.closing_dip_in_ltr::float as closing_dip_in_ltr,
        s.remark,
        s.net_total_collection::float as net_total_collection,
        s.effective_rsp::float as effective_rsp,
        s.collection_check::float as collection_check,
        s.scheme_as_per_ho::float as scheme_as_per_ho,
        s.free_sale_pct::float as free_sale_pct,
        s.sale_date::text as sale_date
      FROM sale_tracker s
      ${hasStationContactMapping
    ? `LEFT JOIN public.station_contact_mapping cm ON UPPER(TRIM(cm.erp_code)) = UPPER(TRIM(s.erp_code))
      LEFT JOIN state_map m ON UPPER(TRIM(COALESCE(NULLIF(TRIM(cm.state), ''), s.state))) = UPPER(TRIM(m.from_state))`
    : 'LEFT JOIN state_map m ON UPPER(TRIM(s.state)) = UPPER(TRIM(m.from_state))'}
      WHERE s.sale_date = $1::date
    `, [activeDate]);

    if (!latestStations || latestStations.length === 0) {
      console.warn('[DATABASE] History found, but date query returned 0 stations. Check data consistency.');
      return null;
    }

    if (shouldLogDbLoad) {
      lastLoggedDbLoadKey = `${activeDate}:${historyRows.length}`;
      console.log(`[DATABASE] Loaded ${latestStations.length} stations for date: ${latestStations[0].sale_date}`);
    }

    const activeStns = latestStations.filter((r: any) => r.sale_qty > 0);
    const networkAvgSale = activeStns.length > 0 
      ? activeStns.reduce((a: number, b: any) => a + b.sale_qty, 0) / activeStns.length 
      : PRODUCT_CONFIG.analytics.defaultStationBenchmarkLitres;
    const tmTargetDaily = await loadTmTargetDailyFromFile(
      path.join(PROJECT_ROOT, 'TM Target Daily.xlsx'),
    ).catch((err) => {
      console.warn(`[TM TARGET DAILY] Could not read TM Target Daily.xlsx: ${err.message}`);
      return null;
    });
    const savedBenchmarks = await loadAppSetting<{
      tmTargets?: Record<string, number>;
      stationTargets?: Record<string, number>;
      mtimeMs?: number;
    }>('sales_benchmarks', {});
    const excelIsNewerOrPrimary =
      !savedBenchmarks.mtimeMs || (tmTargetDaily && tmTargetDaily.mtimeMs >= savedBenchmarks.mtimeMs);
    const statusBandsCfg = PRODUCT_CONFIG.analytics.statusBands;
    const activeMonthPrefix = activeDate.slice(0, 7);
    const activeYearNum = Number(activeDate.slice(0, 4)) || 2026;
    const activeMonthNum = Number(activeDate.slice(5, 7)) || 11;
    const daysInActiveMonth = new Date(Date.UTC(activeYearNum, activeMonthNum, 0)).getUTCDate() || 30;
    const elapsedDaysInMonth = Math.max(1, Number(activeDate.slice(8, 10)) || 1);
    const remainingDaysInMonth = Math.max(0, daysInActiveMonth - elapsedDaysInMonth);
    const mtdByStation = new Map<string, { sale_qty: number; reporting_days: number }>();
    for (const mRow of monthlySalesRows) {
      if (String(mRow.month || '').startsWith(activeMonthPrefix)) {
        mtdByStation.set(String(mRow.erp_code || '').trim().toUpperCase(), {
          sale_qty: Number(mRow.sale_qty) || 0,
          reporting_days: Number(mRow.reporting_days) || 1,
        });
      }
    }

    const networkDowMultipliers = computeNetworkDowMultipliers(
      historyRows
        .filter((hr: any) => hr.date.slice(0, 10) <= activeDate)
        .map((hr: any) => ({ date: hr.date.slice(0, 10), sale_qty: Number(hr.sale_qty) || 0 })),
    );

    const stations: StationRecord[] = latestStations.map((r: any, i: number) => {
      const erpKey = String(r.erp_code || '').trim().toUpperCase();
      const excelStationMeta = tmTargetDaily?.stationMetaByErp[erpKey];
      const fallbackState = excelStationMeta?.state || (r.tm && /elango/i.test(r.tm) ? 'TN' : undefined);
      const normalizedState = normalizeStateCode(r.state, fallbackState);
      const resolvedTm =
        r.tm && r.tm !== 'No TM'
          ? r.tm
          : excelStationMeta?.tm || (/elango/i.test(r.state) ? 'Elango R' : 'No TM');
      const ssName = excelStationMeta?.ss || '';
      const saleDateStr = r.sale_date ? r.sale_date.slice(0, 10) : new Date().toISOString().slice(0, 10);
      const stationRecent7d = recent7dByStation.get(r.erp_code) ?? [
        { date: saleDateStr, sale_qty: r.sale_qty || 0, paytm: r.paytm || 0, collection: r.net_total_collection || r.collection || 0 },
      ];
      const activeRecentDays = stationRecent7d.filter((d) => d.sale_qty > 0);
      const rolling7dBurn = activeRecentDays.length > 0
        ? Number((activeRecentDays.reduce((sum, d) => sum + d.sale_qty, 0) / activeRecentDays.length).toFixed(2))
        : (r.sale_qty > 0 ? r.sale_qty : networkAvgSale);
      const dailyBurn = rolling7dBurn > 0 ? rolling7dBurn : networkAvgSale;
      const closingDip = r.closing_dip_in_ltr || 0;
      const daysLeft = dailyBurn > 0
        ? Number((Math.max(0, closingDip) / dailyBurn).toFixed(1))
        : 99;
      
      const priorDays = stationRecent7d.filter((d) => d.date < saleDateStr && d.sale_qty > 0);
      const priorAvg = priorDays.length > 0
        ? priorDays.reduce((sum, d) => sum + d.sale_qty, 0) / priorDays.length
        : networkAvgSale;
      const trendSlope = r.sale_qty === 0
        ? -100
        : priorAvg > 0
          ? Number((((r.sale_qty - priorAvg) / priorAvg) * 100).toFixed(1))
          : 0;

      const prevDayEntry = previousDate
        ? stationRecent7d.find((d) => d.date === previousDate)
        : undefined;
      const prevDaySaleQty = prevDayEntry !== undefined ? prevDayEntry.sale_qty : null;
      const saleQty = r.sale_qty || 0;
      const dodDeltaQty = prevDaySaleQty !== null ? Number((saleQty - prevDaySaleQty).toFixed(2)) : null;
      const dodDeltaPct = prevDaySaleQty !== null && prevDaySaleQty > 0
        ? Number((((saleQty - prevDaySaleQty) / prevDaySaleQty) * 100).toFixed(1))
        : null;
      const collection = r.collection || 0;
      const netTotalCollection = r.net_total_collection || collection || 0;
      const computedEffRsp = saleQty > 0
        ? Number((netTotalCollection / saleQty).toFixed(2))
        : (r.new_rate || r.erp_rate || 0);
      const effectiveRsp = r.effective_rsp || computedEffRsp;
      const freeSaleLitres = r.free_sale_litres || 0;
      const freeSalePct = r.free_sale_pct || (saleQty > 0 ? Number(((freeSaleLitres / saleQty) * 100).toFixed(2)) : 0);
      const excelTarget = excelStationMeta?.dailyTarget;
      const stationTarget = excelIsNewerOrPrimary
        ? (excelTarget !== undefined && excelTarget > 0
          ? excelTarget
          : savedBenchmarks.stationTargets?.[r.erp_code] ??
            tmTargetDaily?.tmAvgStationTargets[resolvedTm] ??
            savedBenchmarks.tmTargets?.[resolvedTm] ??
            networkAvgSale)
        : (savedBenchmarks.stationTargets?.[r.erp_code] ??
          (excelTarget !== undefined && excelTarget > 0 ? excelTarget : undefined) ??
          savedBenchmarks.tmTargets?.[resolvedTm] ??
          tmTargetDaily?.tmAvgStationTargets[resolvedTm] ??
          networkAvgSale);
      const achievementPct = stationTarget > 0 ? Number(((saleQty / stationTarget) * 100).toFixed(1)) : 0;
      const targetVarianceQty = Number((saleQty - stationTarget).toFixed(2));
      const statusBand =
        achievementPct >= statusBandsCfg.achievedPct
          ? 'Achieved'
          : achievementPct >= statusBandsCfg.nearPct
            ? 'On track'
            : achievementPct >= statusBandsCfg.belowPct
              ? 'At risk'
              : 'Behind';

      const paytmVal = r.paytm || 0;
      const cashValRaw = r.net_cash_collection || 0;
      const cashVal = cashValRaw > 0 ? cashValRaw : Math.max(0, netTotalCollection - paytmVal);
      const paymentDenom = paytmVal + cashVal > 0 ? Math.max(netTotalCollection, paytmVal + cashVal) : netTotalCollection;
      const digitalPct = paymentDenom > 0 ? Number(((paytmVal / paymentDenom) * 100).toFixed(1)) : 0;
      const cashPct = paymentDenom > 0 ? Number(((cashVal / paymentDenom) * 100).toFixed(1)) : 0;

      // Prior 7-day Digital % vs Today's Cash Spike %
      const priorPayDays = priorDays.filter((d) => (d.collection || 0) > 0);
      const prior7dPaytmSum = priorPayDays.reduce((s, d) => s + (d.paytm || 0), 0);
      const prior7dCollSum = priorPayDays.reduce((s, d) => s + (d.collection || 0), 0);
      const prior7dDigitalPct = prior7dCollSum > 0
        ? Number(((prior7dPaytmSum / prior7dCollSum) * 100).toFixed(1))
        : digitalPct;
      const cashSpikePct = Number((prior7dDigitalPct - digitalPct).toFixed(1));

      // Month-to-Date (MTD) Cumulative Pacing & End-of-Month (EOM) Landing Projection
      const monthlyTargetVal =
        excelStationMeta?.monthlyTarget && excelStationMeta.monthlyTarget > 0
          ? excelStationMeta.monthlyTarget
          : Number((stationTarget * daysInActiveMonth).toFixed(2));
      const mtdEntry = mtdByStation.get(erpKey);
      const mtdSaleQty = mtdEntry ? mtdEntry.sale_qty : saleQty;
      const mtdReportingDays = mtdEntry ? mtdEntry.reporting_days : 1;
      const mtdProRataTarget = Number((stationTarget * elapsedDaysInMonth).toFixed(2));
      const mtdAchievementPct = mtdProRataTarget > 0
        ? Number(((mtdSaleQty / mtdProRataTarget) * 100).toFixed(1))
        : 0;
      const monthlyTargetAchievedPct = monthlyTargetVal > 0
        ? Number(((mtdSaleQty / monthlyTargetVal) * 100).toFixed(1))
        : 0;
      const requiredAskingRate = remainingDaysInMonth > 0
        ? Number((Math.max(0, monthlyTargetVal - mtdSaleQty) / remainingDaysInMonth).toFixed(2))
        : 0;
      const projectedEomSaleQty = Number((mtdSaleQty + rolling7dBurn * remainingDaysInMonth).toFixed(2));
      const projectedEomAchievementPct = monthlyTargetVal > 0
        ? Number(((projectedEomSaleQty / monthlyTargetVal) * 100).toFixed(1))
        : 0;

      const resolvedTankCap = r.tank_cap || PRODUCT_CONFIG.analytics.defaultTankCapacity;
      const installedTankCapLtr = parseTankCapacityLitres(resolvedTankCap);
      const availableUllageLtr =
        installedTankCapLtr !== null ? Math.max(0, Math.round(installedTankCapLtr - closingDip)) : null;

      const dryOutPrediction = predictStation7dAndDryOut(
        saleDateStr,
        closingDip,
        dailyBurn,
        stationRecent7d,
        networkDowMultipliers,
      );

      // Chronic Zero-Sale Streak & SLA Escalation Tier
      const zeroMeta = saleQty === 0 ? zeroStreakByErp.get(erpKey) : undefined;
      const streakDays = saleQty === 0 ? (zeroMeta?.streakDays ?? 1) : 0;
      const priorActiveBurn = saleQty === 0
        ? (zeroMeta?.priorActiveBurn && zeroMeta.priorActiveBurn > 0 ? zeroMeta.priorActiveBurn : stationTarget || networkAvgSale)
        : 0;
      const slaTier =
        streakDays === 0
          ? undefined
          : streakDays <= 2
            ? 'Tier 1: Field / SS Check (24h SLA)'
            : streakDays <= 7
              ? 'Tier 2: TM Escalation (48h SLA)'
              : streakDays <= 14
                ? 'Tier 3: Zonal / Coord Escalation'
                : 'Tier 4: HO / PESO Legal / Structural';
      const stationNominalRsp =
        r.new_rate || r.erp_rate || PRODUCT_CONFIG.analytics.fallbackRetailPricePerLitre;
      const estLostLitres = streakDays > 0 ? Math.round(streakDays * priorActiveBurn) : 0;
      const estLostRevenueRs = streakDays > 0 ? Math.round(estLostLitres * stationNominalRsp) : 0;

      return {
        id: `station-${i + 1}-${r.erp_code}`,
        erp_code: r.erp_code,
        alds_name: r.alds_name,
        type: r.type,
        coordinator: r.coordinator,
        state: normalizedState,
        tm: resolvedTm,
        tank_cap: r.tank_cap || PRODUCT_CONFIG.analytics.defaultTankCapacity,
        sale_qty: saleQty,
        collection,
        new_rate: r.new_rate || 0,
        other: r.other || 0,
        diff: r.diff || 0,
        erp_rate: r.erp_rate || 0,
        ret_test_cal: r.ret_test_cal || 0,
        free_sale_litres: freeSaleLitres,
        free_sale_rupees: r.free_sale_rupees || 0,
        scheme: r.scheme || 0,
        discount: Number(((r.scheme || 0) + (r.diff || 0)).toFixed(2)),
        paytm: paytmVal,
        net_cash_collection: cashVal,
        closing_dip_in_ltr: closingDip,
        remark: r.remark || '',
        net_total_collection: netTotalCollection,
        effective_rsp: effectiveRsp,
        collection_check: r.collection_check || 0,
        scheme_as_per_ho: r.scheme_as_per_ho || 0,
        free_sale_pct: freeSalePct,
        sale_date: saleDateStr,
        days_left: daysLeft,
        rolling_7d_burn: rolling7dBurn,
        prev_day_sale_qty: prevDaySaleQty,
        dod_delta_qty: dodDeltaQty,
        dod_delta_pct: dodDeltaPct,
        trend_slope: trendSlope,
        status_band: statusBand as any,
        recent_7d_sales: stationRecent7d,
        daily_target: Number(stationTarget.toFixed(2)),
        monthly_target: monthlyTargetVal,
        target_achievement_pct: achievementPct,
        target_variance_qty: targetVarianceQty,
        ss_name: ssName,
        historical_months: excelStationMeta?.historicalMonths ?? [],
        starting_month_label: excelStationMeta?.startingMonthLabel ?? 'Month 1',
        starting_month_avg_daily: excelStationMeta?.startingMonthAvgDaily ?? 0,
        latest_month_label: excelStationMeta?.latestMonthLabel ?? 'Latest Month',
        latest_month_avg_daily: excelStationMeta?.latestMonthAvgDaily ?? 0,
        three_month_avg_daily: excelStationMeta?.threeMonthAvgDaily ?? 0,
        three_month_change_litres: excelStationMeta?.threeMonthChangeLitres ?? 0,
        three_month_change_pct: excelStationMeta?.threeMonthChangePct ?? 0,
        target_vs_starting_month_pct: excelStationMeta?.targetVsStartingMonthPct ?? 0,
        is_consecutive_3m_decline: excelStationMeta?.isConsecutive3mDecline ?? false,
        digital_pct: digitalPct,
        cash_pct: cashPct,
        mtd_sale_qty: mtdSaleQty,
        mtd_reporting_days: mtdReportingDays,
        mtd_pro_rata_target: mtdProRataTarget,
        mtd_achievement_pct: mtdAchievementPct,
        monthly_target_achieved_pct: monthlyTargetAchievedPct,
        required_asking_rate_l_per_day: requiredAskingRate,
        projected_eom_sale_qty: projectedEomSaleQty,
        projected_eom_achievement_pct: projectedEomAchievementPct,
        prior_7d_digital_pct: prior7dDigitalPct,
        cash_spike_pct: cashSpikePct,
        smart_days_left: dryOutPrediction.smart_days_left,
        expected_dryout_date: dryOutPrediction.expected_dryout_date,
        expected_dryout_shift: dryOutPrediction.expected_dryout_shift,
        expected_dryout_label: dryOutPrediction.expected_dryout_label,
        installed_tank_capacity_ltr: installedTankCapLtr,
        available_ullage_ltr: availableUllageLtr,
        ...(saleQty === 0
          ? {
              zero_sale_streak_days: streakDays,
              last_active_sale_date: zeroMeta?.lastActiveDate ?? null,
              prior_active_burn_lpd: Number(priorActiveBurn.toFixed(1)),
              zero_sale_sla_tier: slaTier,
              estimated_lost_litres: estLostLitres,
              estimated_lost_revenue_rs: estLostRevenueRs,
            }
          : {}),
      };
    });

    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const historyUpToDate = historyRows
      .filter((hr: any) => hr.date.slice(0, 10) <= activeDate)
      .map((hr: any) => {
        const dStr = hr.date.slice(0, 10);
        const d = new Date(`${dStr}T00:00:00Z`);
        const dow = d.getUTCDay();
        const effRsp = hr.sale_qty > 0
          ? hr.collection / hr.sale_qty
          : PRODUCT_CONFIG.analytics.fallbackRetailPricePerLitre;
        const paytmColl = Number(hr.paytm_collection) || 0;
        const rawCashColl = Number(hr.cash_collection) || 0;
        const totalColl = Number(hr.collection) || 0;
        const cashColl = rawCashColl > 0 ? rawCashColl : Math.max(0, totalColl - paytmColl);
        const denom = Math.max(totalColl, paytmColl + cashColl, 1);
        return {
          date: hr.date.slice(0, 10),
          day_name: dayNames[dow],
          sale_qty: hr.sale_qty,
          collection: hr.collection,
          effective_rsp: Math.round(effRsp * 100) / 100,
          active_stations: hr.active_stations,
          zero_sale_count: hr.zero_sale_count,
          paytm_collection: paytmColl,
          cash_collection: cashColl,
          digital_pct: totalColl > 0 ? Number(((paytmColl / denom) * 100).toFixed(1)) : 0,
          cash_pct: totalColl > 0 ? Number(((cashColl / denom) * 100).toFixed(1)) : 0,
          nominal_rsp: hr.nominal_rsp ? Number(Number(hr.nominal_rsp).toFixed(2)) : Math.round(effRsp * 100) / 100,
        };
      });

    return processDataset(
      stations,
      'PostgreSQL Database (sale_tracker)',
      historyUpToDate,
      monthlySalesRows,
      recent7dDates,
      availableDates,
      previousDate,
      tmTargetDaily,
      stateHistoryRows,
      recent7dStationRows,
    );
  } catch (err: any) {
    console.error('[DATABASE] Critical query failure:', err.message);
    return null;
  }
}

async function processDataset(
  stations: StationRecord[],
  sourceFileName: string,
  historySeries: any[],
  monthlySalesRows: StationMonthlySales[],
  recent7dDates: string[] = [],
  availableDates: string[] = [],
  previousDate: string | null = null,
  tmTargetDaily: TmTargetDailySummary | null = null,
  stateHistoryRows: Array<{ state: string; date: string; sale_qty: number; nominal_rsp?: number }> = [],
  recent7dStationRows: Array<{ erp_code: string; date: string; sale_qty: number; paytm: number; collection: number }> = [],
) {
  const dailyView = getDailyView(stations);
  const statesSummary = getStatePeriodView(stations);
  const tmSummary = getTMPeriodView(
    stations,
    tmTargetDaily?.tmAvgStationTargets,
    tmTargetDaily?.tmTotalDailyTargets,
  );
  const typeSummary = getTypePeriodView(stations);
  const exceptions = getExceptionsView(stations);
  const dataStatus = getDataStatusView(stations);

  const stationsTotal = stations.length;
  const zeroSaleStations = stations.filter((s) => s.sale_qty === 0);
  const stationsWithSale = stationsTotal - zeroSaleStations.length;

  const totalSaleQty = dailyView.sale_qty;
  const totalCollection = dailyView.net_total_collection;
  const averageRsp = dailyView.nominal_rsp_avg;
  const effectiveRsp = dailyView.effective_rsp_avg;
  const collectionGapPerL = Number((averageRsp - effectiveRsp).toFixed(2));

  let persistedErrors: PersistedForecastErrors | undefined;
  let learningStatus = 'Forecast feedback storage is unavailable.';
  if (isLoaderConfigured()) {
    try {
    await queryLoader(`
      UPDATE forecast_feedback AS f
      SET actual_sale_qty = s.actual_sale_qty,
          evaluated_at = NOW(),
          updated_at = NOW()
      FROM (
        SELECT sale_date, SUM(sale_qty) AS actual_sale_qty
        FROM sale_tracker
        GROUP BY sale_date
      ) AS s
      WHERE f.target_date = s.sale_date
        AND f.actual_sale_qty IS DISTINCT FROM s.actual_sale_qty
    `);
    const feedbackRows = await queryLoader<{
      horizon_day: number;
      sample_count: number;
      ensemble_bias_pct: number | null;
      linear_mape: number | null;
      holt_winters_mape: number | null;
      naive_mape: number | null;
      weekday_mape: number | null;
    }>(`
      SELECT
        (target_date - forecast_origin_date)::int AS horizon_day,
        COUNT(*) FILTER (WHERE actual_sale_qty > 0)::int AS sample_count,
        AVG((predicted_ensemble - actual_sale_qty) / NULLIF(actual_sale_qty, 0)) * 100 AS ensemble_bias_pct,
        AVG(ABS(predicted_linear - actual_sale_qty) / NULLIF(actual_sale_qty, 0)) * 100 AS linear_mape,
        AVG(ABS(predicted_holt_winters - actual_sale_qty) / NULLIF(actual_sale_qty, 0)) * 100 AS holt_winters_mape,
        AVG(ABS(predicted_naive - actual_sale_qty) / NULLIF(actual_sale_qty, 0)) * 100 AS naive_mape,
        AVG(ABS(predicted_weekday - actual_sale_qty) / NULLIF(actual_sale_qty, 0)) * 100 AS weekday_mape
      FROM forecast_feedback
      WHERE actual_sale_qty IS NOT NULL
        AND actual_sale_qty > 0
        AND target_date <= $1::date
      GROUP BY horizon_day
    `, [stations[0]?.sale_date]);
    const recentOutcomeRows = await queryLoader<{
      target_date: string;
      predicted_ensemble: number;
      predicted_linear: number;
      predicted_holt_winters: number;
      predicted_naive: number;
      predicted_weekday: number;
      actual_sale_qty: number;
      station_remark_signals?: Array<{
        station_name: string;
        erp_code: string;
        sale_qty: number;
        prior_7d_avg: number;
        change_litres: number;
        remark: string;
      }>;
    }>(`
      SELECT
        target_date::text,
        predicted_ensemble::float,
        predicted_linear::float,
        predicted_holt_winters::float,
        predicted_naive::float,
        predicted_weekday::float,
        actual_sale_qty::float
      FROM (
        SELECT DISTINCT ON (target_date)
          target_date,
          forecast_origin_date,
          predicted_ensemble,
          predicted_linear,
          predicted_holt_winters,
          predicted_naive,
          predicted_weekday,
          actual_sale_qty
        FROM forecast_feedback
        WHERE actual_sale_qty IS NOT NULL
          AND actual_sale_qty > 0
          AND target_date <= $1::date
        ORDER BY target_date, forecast_origin_date DESC
      ) AS latest_outcome_per_day
      ORDER BY target_date DESC
      LIMIT 10
    `, [stations[0]?.sale_date]);
    const stationRemarkRows = await queryLoader<{
      target_date: string;
      station_name: string;
      erp_code: string;
      sale_qty: number;
      prior_7d_avg: number;
      change_litres: number;
      remark: string;
    }>(`
      WITH recent_targets AS (
        SELECT target_date
        FROM (
          SELECT DISTINCT ON (target_date)
            target_date,
            forecast_origin_date
          FROM forecast_feedback
          WHERE actual_sale_qty IS NOT NULL
            AND actual_sale_qty > 0
            AND target_date <= $1::date
          ORDER BY target_date, forecast_origin_date DESC
        ) AS latest_outcome_per_day
        ORDER BY target_date DESC
        LIMIT 10
      ),
      station_context AS (
        SELECT
          actual.sale_date::text AS target_date,
          actual.alds_name AS station_name,
          actual.erp_code,
          actual.sale_qty::float AS sale_qty,
          prior.prior_7d_avg::float AS prior_7d_avg,
          (actual.sale_qty - prior.prior_7d_avg)::float AS change_litres,
          TRIM(actual.remark) AS remark,
          ROW_NUMBER() OVER (
            PARTITION BY actual.sale_date
            ORDER BY ABS(actual.sale_qty - prior.prior_7d_avg) DESC
          ) AS remark_rank
        FROM recent_targets AS target
        JOIN sale_tracker AS actual ON actual.sale_date = target.target_date
        CROSS JOIN LATERAL (
          SELECT AVG(previous.sale_qty) AS prior_7d_avg
          FROM sale_tracker AS previous
          WHERE previous.erp_code = actual.erp_code
            AND previous.sale_date < actual.sale_date
            AND previous.sale_date >= actual.sale_date - INTERVAL '7 days'
        ) AS prior
        WHERE NULLIF(TRIM(actual.remark), '') IS NOT NULL
          AND prior.prior_7d_avg IS NOT NULL
      )
      SELECT target_date, station_name, erp_code, sale_qty,
             prior_7d_avg, change_litres, remark
      FROM station_context
      WHERE remark_rank <= 3
      ORDER BY target_date DESC, remark_rank
    `, [stations[0]?.sale_date]);
    const remarkSignalsByDate = new Map<string, NonNullable<typeof recentOutcomeRows[number]['station_remark_signals']>>();
    for (const row of stationRemarkRows) {
      const signals = remarkSignalsByDate.get(row.target_date) ?? [];
      signals.push({
        station_name: row.station_name,
        erp_code: row.erp_code,
        sale_qty: Number(row.sale_qty),
        prior_7d_avg: Number(row.prior_7d_avg),
        change_litres: Number(row.change_litres),
        remark: row.remark,
      });
      remarkSignalsByDate.set(row.target_date, signals);
    }
    for (const outcome of recentOutcomeRows) {
      outcome.station_remark_signals = remarkSignalsByDate.get(outcome.target_date) ?? [];
    }
    if (feedbackRows.length > 0) {
      const evaluatedCount = feedbackRows.reduce((sum, row) => sum + Number(row.sample_count || 0), 0);
      const weightedModelMape = (key: 'linear_mape' | 'holt_winters_mape' | 'naive_mape' | 'weekday_mape') => {
        const validRows = feedbackRows.filter(row => row[key] !== null);
        const count = validRows.reduce((sum, row) => sum + Number(row.sample_count || 0), 0);
        return count > 0
          ? validRows.reduce((sum, row) => sum + Number(row[key]) * Number(row.sample_count || 0), 0) / count
          : undefined;
      };
      persistedErrors = {
        sample_count: evaluatedCount,
        mape: {
          linear: weightedModelMape('linear_mape'),
          holt_winters: weightedModelMape('holt_winters_mape'),
          naive_last_week: weightedModelMape('naive_mape'),
          same_weekday_avg: weightedModelMape('weekday_mape'),
        },
        ensemble_bias_pct_by_horizon: Object.fromEntries(
          feedbackRows
            .filter(row => row.ensemble_bias_pct !== null)
            .map(row => [Number(row.horizon_day), Number(row.ensemble_bias_pct) / 100])
        ),
        recent_outcomes: recentOutcomeRows,
      };
    }
      learningStatus = 'Forecast outcomes are being evaluated against actual network sales.';
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[FORECAST FEEDBACK] Persistence unavailable: ${message}`);
      const diskFeedback = getSettingSync<PersistedForecastErrors | undefined>('forecast_feedback_cache', undefined);
      if (diskFeedback && diskFeedback.sample_count > 0) {
        persistedErrors = diskFeedback;
      }
      learningStatus = 'Adaptive walk-forward & disk-persisted forecast error learning is active.';
    }
  } else {
    const diskFeedback = getSettingSync<PersistedForecastErrors | undefined>('forecast_feedback_cache', undefined);
    if (diskFeedback && diskFeedback.sample_count > 0) {
      persistedErrors = diskFeedback;
    }
    learningStatus = 'Adaptive walk-forward & disk-persisted forecast error learning is active.';
  }

  const activeStationActions = await loadStationActionsForDate(dailyView.sale_date);

  const forecastEngineResult = generateForecast(
    historySeries,
    7,
    stations,
    persistedErrors,
    activeStationActions,
  );
  const stateForecasts = generateStateForecasts(
    stateHistoryRows.map((row) => ({
      ...row,
      state: normalizeStateCode(row.state),
      date: row.date.slice(0, 10),
      sale_qty: Number(row.sale_qty) || 0,
    })),
  );
  if (persistedErrors && persistedErrors.sample_count > 0) {
    setSettingFireAndForget('forecast_feedback_cache', persistedErrors, 'forecast-learning');
  }
  forecastEngineResult.learning_status = learningStatus;

  if (isLoaderConfigured()) {
    try {
      const forecastOriginDate = stations[0]?.sale_date;
      if (forecastOriginDate && forecastEngineResult.forecast.length > 0) {
        const valuesClause: string[] = [];
        const params: any[] = [];
        forecastEngineResult.forecast.forEach((forecast, idx) => {
          const offset = idx * 7;
          valuesClause.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, NULL, NOW())`);
          params.push(
            forecastOriginDate,
            forecast.date,
            forecast.predicted_qty,
            forecast.linear_pred,
            forecast.holt_winters_pred,
            forecast.naive_last_week,
            forecast.same_weekday_avg,
          );
        });
        await queryLoader(`
          INSERT INTO forecast_feedback (
            forecast_origin_date, target_date, predicted_ensemble,
            predicted_linear, predicted_holt_winters, predicted_naive, predicted_weekday,
            actual_sale_qty, updated_at
          )
          VALUES ${valuesClause.join(', ')}
          ON CONFLICT (forecast_origin_date, target_date) DO UPDATE SET
            predicted_ensemble = EXCLUDED.predicted_ensemble,
            predicted_linear = EXCLUDED.predicted_linear,
            predicted_holt_winters = EXCLUDED.predicted_holt_winters,
            predicted_naive = EXCLUDED.predicted_naive,
            predicted_weekday = EXCLUDED.predicted_weekday,
            updated_at = NOW()
        `, params);
        forecastEngineResult.learning_status = persistedErrors && persistedErrors.sample_count > 0
          ? `Saved forecasts are scored against network-wide actuals; learning is active with ${persistedErrors.sample_count} evaluated outcome(s) and strengthens as evidence grows.`
          : 'Saved forecasts are scored against network-wide actuals; learning begins when actual outcomes are available.';
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[FORECAST FEEDBACK] Forecast save failed: ${message}`);
      forecastEngineResult.learning_status = `Forecast save failed: ${message}`;
    }
  }

  // Deep Statistical & Outlier Analysis
  const comprehensiveAnalysis = runComprehensiveAnalysis(stations);

  // Health Score (driven by configurable weights in product-config.json)
  const hsCfg = PRODUCT_CONFIG.analytics.healthScore;
  const activeRatio = (stationsWithSale / (stationsTotal || 1)) * hsCfg.activeStationWeight;
  const gapPenalty = Math.max(0, hsCfg.collectionGapMaxScore - collectionGapPerL * hsCfg.collectionGapMultiplier);
  const freeSalePenalty = Math.max(0, hsCfg.freeSaleMaxScore - (dailyView.free_sale_litres / (totalSaleQty || 1)) * hsCfg.freeSaleMultiplier);

  const stockoutRiskStations = stations
    .filter((s) => s.days_left < PRODUCT_CONFIG.analytics.stockoutWarningDays && (s.sale_qty > 0 || (s.rolling_7d_burn || 0) > 0))
    .sort((a, b) => a.days_left - b.days_left)
    .map((s) => ({
      code: s.erp_code,
      name: s.alds_name,
      state: s.state,
      stock_ltr: s.closing_dip_in_ltr || 0,
      daily_burn_ltr: s.rolling_7d_burn || s.sale_qty,
      days_left: s.days_left,
      remark: s.remark || (s.days_left < PRODUCT_CONFIG.analytics.stockoutCriticalDays ? 'Immediate Replenishment Needed' : 'Low Buffer'),
    }));

  const stockoutPenalty = Math.max(0, hsCfg.stockoutMaxScore - stockoutRiskStations.length * hsCfg.stockoutStationPenalty);
  const healthScore = Math.min(100, Math.max(0, Math.round(activeRatio + gapPenalty + freeSalePenalty + stockoutPenalty)));

  // Top / Bottom Performers
  const sortedByQty = [...stations].sort((a, b) => b.sale_qty - a.sale_qty);
  const topPerformingStations = sortedByQty.slice(0, 10);
  const bottomPerformingStations = sortedByQty.filter((s) => s.sale_qty > 0).slice(-10);

  const topDecliningStations = stations
    .map((station) => {
      const history = monthlySalesRows.filter((row) => row.erp_code === station.erp_code);
      const reportingDays = history.reduce((sum, row) => sum + row.reporting_days, 0);
      const averageDailySale = reportingDays > 0
        ? history.reduce((sum, row) => sum + row.sale_qty, 0) / reportingDays
        : 0;
      const dropLitres = Math.max(0, averageDailySale - station.sale_qty);
      const dropPct = averageDailySale > 0 ? (dropLitres / averageDailySale) * 100 : 0;
      return {
        code: station.erp_code,
        name: station.alds_name,
        state: station.state,
        drop_pct: dropPct,
        drop_litres: dropLitres,
        current_sale: station.sale_qty,
        average_daily_sale: averageDailySale,
      };
    })
    .filter((station) => station.drop_pct >= 5)
    .sort((a, b) => b.drop_pct - a.drop_pct)
    .slice(0, 10);

  const prevHistoryPoint = previousDate
    ? historySeries.find((h) => h.date === previousDate)
    : undefined;
  const previousDateSaleQty = prevHistoryPoint ? Number(prevHistoryPoint.sale_qty) : null;
  const previousDateCollection = prevHistoryPoint ? Number(prevHistoryPoint.collection) : null;
  const dodSaleChangePct =
    previousDateSaleQty !== null && previousDateSaleQty > 0
      ? Number((((totalSaleQty - previousDateSaleQty) / previousDateSaleQty) * 100).toFixed(1))
      : null;

  const latestAvailableDate = availableDates[0] || dailyView.sale_date;
  const isHistoricalRequest = Boolean(availableDates.length > 0 && dailyView.sale_date !== latestAvailableDate);
  const { dateStr: currentIstDate } = getCurrentIstDateAndMinutes();
  const currentMs = Date.parse(`${currentIstDate}T00:00:00Z`);
  const latestMs = Date.parse(`${latestAvailableDate}T00:00:00Z`);
  const expectedOperatingDate = new Date(currentMs - 86400000).toISOString().slice(0, 10);
  const lagDays = Number.isFinite(currentMs) && Number.isFinite(latestMs)
    ? Math.max(0, Math.round((currentMs - latestMs) / 86400000))
    : 0;
  // Normal daily workflow: uploading yesterday's (T-1) sheet today -> lagDays <= 1 is fresh!
  const isStaleData = !isHistoricalRequest && lagDays >= 2;
  const freshnessStatusLabel = lagDays === 0
    ? 'Same-day telemetry loaded'
    : lagDays === 1
    ? `Up to date (Yesterday T-1: ${latestAvailableDate})`
    : `Stale by ${lagDays} days (Latest DB: ${latestAvailableDate}, Expected: ${expectedOperatingDate})`;

  const rspElasticity = analyzeRspElasticity(
    historySeries,
    stateHistoryRows.map((row) => ({
      state: normalizeStateCode(row.state),
      date: row.date.slice(0, 10),
      sale_qty: Number(row.sale_qty) || 0,
      nominal_rsp: row.nominal_rsp ? Number(row.nominal_rsp) : undefined,
    })),
  );

  const basePayload: any = {
    date: dailyView.sale_date,
    data_freshness: {
      latest_db_date: latestAvailableDate,
      current_ist_date: currentIstDate,
      expected_operating_date: expectedOperatingDate,
      lag_days: lagDays,
      is_stale: isStaleData,
      status_label: freshnessStatusLabel,
    },
    rsp_elasticity: rspElasticity,
    available_dates: availableDates.length > 0 ? availableDates : [dailyView.sale_date],
    previous_date: previousDate,
    previous_date_sale_qty: previousDateSaleQty,
    previous_date_collection: previousDateCollection,
    dod_sale_change_pct: dodSaleChangePct,
    is_live: true,
    source_file: sourceFileName,
    stations_total: stationsTotal,
    stations_with_sale: stationsWithSale,
    zero_sale_count: zeroSaleStations.length,
    total_sale_qty: totalSaleQty,
    total_collection: totalCollection,
    average_rsp: averageRsp,
    effective_rsp: effectiveRsp,
    collection_gap_per_l: collectionGapPerL,
    total_free_sale_litres: dailyView.free_sale_litres,
    total_free_sale_rupees: dailyView.free_sale_rupees,
    total_paytm_collection: dailyView.paytm,
    total_cash_collection: dailyView.net_cash_collection,
    health_score: healthScore,
    stockout_risk_stations: stockoutRiskStations,
    zero_sale_stations: zeroSaleStations,
    top_declining_stations: topDecliningStations,
    top_performing_stations: topPerformingStations,
    bottom_performing_stations: bottomPerformingStations,
    forecast: forecastEngineResult,
    state_forecasts: stateForecasts,
    history_30d: historySeries.slice(-30),
    history_all: historySeries,
    recent_7d_dates: recent7dDates,
    station_monthly_sales: monthlySalesRows,
    states_summary: statesSummary,
    tm_summary: tmSummary,
    type_summary: typeSummary,
    all_stations: stations,
    exceptions,
    data_status: dataStatus,
    comprehensive_analysis: comprehensiveAnalysis,
    tm_target_meta: tmTargetDaily
      ? {
          source_file: tmTargetDaily.sourceFile,
          period_label: tmTargetDaily.periodLabel,
          monthly_target_label: tmTargetDaily.monthlyTargetLabel,
          historical_month_labels: tmTargetDaily.historicalMonthLabels,
          updated_at: tmTargetDaily.updatedAt,
          station_count: tmTargetDaily.stationCount,
          tm_count: tmTargetDaily.tmCount,
          total_network_daily_target: tmTargetDaily.totalNetworkDailyTarget,
          total_network_monthly_target: tmTargetDaily.totalNetworkMonthlyTarget,
          tm_total_targets: tmTargetDaily.tmTotalDailyTargets,
          tm_avg_targets: tmTargetDaily.tmAvgStationTargets,
          station_targets: tmTargetDaily.stationTargetsByErp,
        }
      : undefined,
  };

  // R2: Net Contribution ₹ & Cash-in-Hand Risk
  const priorPaymentPoints: PriorDayPaymentPoint[] = recent7dStationRows
    .filter((row) => row.date.slice(0, 10) < dailyView.sale_date)
    .map((row) => ({
      erp_code: row.erp_code,
      date: row.date.slice(0, 10),
      sale_qty: Number(row.sale_qty) || 0,
      paytm: Number(row.paytm) || 0,
      collection: Number(row.collection) || 0,
    }));
  const unitEconomics = computeNetContributionAndCashRisk(
    stations,
    priorPaymentPoints,
    PRODUCT_CONFIG.analytics,
  );
  basePayload.net_contribution = unitEconomics.netContribution;
  basePayload.cash_risk = unitEconomics.cashRisk;

  // R4: Live TM Gamification (ranks, deltas, streaks, Next Rank Gap, Friday/Monday trophies)
  const snapshotHistory = await loadTmRankSnapshotsHistory(dailyView.sale_date, 30).catch(() => []);
  const stationMetaByErp = new Map<string, StationRecord>();
  for (const st of stations) {
    stationMetaByErp.set(st.erp_code.trim().toUpperCase(), st);
  }
  const derivedByDateTm = new Map<
    string,
    { date: string; tm: string; state: string; sale: number; coll: number; paytm: number; targetSum: number }
  >();
  for (const row of recent7dStationRows) {
    const d = row.date.slice(0, 10);
    if (!d || d >= dailyView.sale_date) continue;
    const st = stationMetaByErp.get(String(row.erp_code || '').trim().toUpperCase());
    if (!st || !st.tm || st.tm === 'No TM') continue;
    const key = `${d}|${st.tm.trim().toLowerCase()}`;
    const existing = derivedByDateTm.get(key) ?? {
      date: d,
      tm: st.tm,
      state: /elango/i.test(st.tm) ? 'TN' : normalizeStateCode(st.state),
      sale: 0,
      coll: 0,
      paytm: 0,
      targetSum: 0,
    };
    existing.sale += Number(row.sale_qty) || 0;
    existing.coll += Number(row.collection) || 0;
    existing.paytm += Number(row.paytm) || 0;
    existing.targetSum += Number(st.daily_target) || 0;
    derivedByDateTm.set(key, existing);
  }
  const tmTotalTargetsNormalized = new Map<string, number>();
  if (tmTargetDaily?.tmTotalDailyTargets) {
    for (const [tmNameKey, val] of Object.entries(tmTargetDaily.tmTotalDailyTargets)) {
      const clean = tmNameKey.trim().toLowerCase();
      if (clean && val > 0) tmTotalTargetsNormalized.set(clean, val);
    }
  }
  const derivedHistoryPoints: TmDailyHistoryPoint[] = [];
  for (const agg of derivedByDateTm.values()) {
    const tmDailyTgt =
      tmTargetDaily?.tmTotalDailyTargets?.[agg.tm] ||
      tmTotalTargetsNormalized.get(agg.tm.trim().toLowerCase()) ||
      agg.targetSum;
    derivedHistoryPoints.push({
      date: agg.date,
      tm: agg.tm,
      state: agg.state,
      total_sale_qty: Number(agg.sale.toFixed(2)),
      daily_target: Number(tmDailyTgt.toFixed(2)),
      efficiency_pct: tmDailyTgt > 0 ? Number(((agg.sale / tmDailyTgt) * 100).toFixed(1)) : 0,
      digital_pct: agg.coll > 0 ? Number(((agg.paytm / agg.coll) * 100).toFixed(1)) : 0,
    });
  }
  const combinedTmHistory = mergeTmHistoryWithDerivedTargets(snapshotHistory, derivedHistoryPoints);
  const tmGamification = computeTmGamification({
    currentTms: tmSummary,
    dailyTmHistory: combinedTmHistory,
    allStations: stations,
    asOfDate: dailyView.sale_date,
    previousDate,
  });
  const gamificationByTm = new Map(
    tmGamification.entries.map((entry) => [entry.tm.trim().toLowerCase(), entry]),
  );
  for (const tmRow of tmSummary) {
    const entry = gamificationByTm.get(tmRow.tm.trim().toLowerCase());
    if (entry) {
      tmRow.primary_state = entry.primaryState;
      tmRow.rank = entry.rank;
      tmRow.rank_delta = entry.rankDelta;
      tmRow.rank_delta_label = entry.rankDeltaLabel;
      tmRow.streak_days = entry.streakDays;
      tmRow.next_rank_gap_litres = entry.nextRankGapLitres;
      tmRow.next_rank_gap_label = entry.nextRankGapLabel;
    } else if (/elango/i.test(tmRow.tm)) {
      tmRow.primary_state = 'TN';
    }
  }
  basePayload.tm_gamification = tmGamification;
  void persistTmRankSnapshots(dailyView.sale_date, tmGamification.entries).catch(() => {});

  // R3: Recent Station Field Notes (WhatsApp 1 / 2 replies)
  const noteDates = [dailyView.sale_date, ...(previousDate ? [previousDate] : [])];
  const recentFieldNotes = await loadStationFieldNotesForEmail(noteDates).catch(() => [] as StationFieldNote[]);
  basePayload.recent_field_notes = recentFieldNotes;
  if (recentFieldNotes.length > 0) {
    const notesByErp = new Map<string, StationFieldNote[]>();
    for (const note of recentFieldNotes) {
      const code = (note.erp_code || '').trim().toUpperCase();
      if (!code) continue;
      const list = notesByErp.get(code) ?? [];
      list.push(note);
      notesByErp.set(code, list);
    }
    for (const st of stations) {
      const notes = notesByErp.get(st.erp_code.trim().toUpperCase());
      if (notes && notes.length > 0) {
        st.latest_field_notes = notes;
      }
    }
  }

  // R1: Action Memory & Accountability Ledger summary
  basePayload.action_ledger = await loadActionLedgerSummary(dailyView.sale_date).catch(() => undefined);

  // R2: 60-Second Morning Stories (computed AFTER tm_gamification & cash_risk)
  basePayload.morning_stories = buildMorningStories(basePayload, unitEconomics);

  basePayload.weekly_digest = computeWeeklyExecutiveDigest(basePayload);
  return basePayload;
}

// Single-flight: concurrent callers (UI polls, automation, alerts) share one DB load
// instead of stampeding PostgreSQL with parallel heavy queries.
const telemetryInFlight = new Map<string, Promise<any>>();
let lastLoggedDbVerificationKey = '';

export async function getTelemetryData(forceRefresh = false, requestedDate?: string) {
  const key = `${forceRefresh ? 'r' : 'c'}:${requestedDate || ''}`;
  const existing = telemetryInFlight.get(key) || (!forceRefresh ? telemetryInFlight.get(`r:${requestedDate || ''}`) : undefined);
  if (existing) return existing;
  const task = getTelemetryDataUncoalesced(forceRefresh, requestedDate).finally(() => {
    if (telemetryInFlight.get(key) === task) telemetryInFlight.delete(key);
  });
  telemetryInFlight.set(key, task);
  return task;
}

export function schedulePostIngestRefresh(
  saleDate: string,
  refreshRunner?: (targetDate: string) => Promise<any>,
): Promise<any> {
  const key = `r:${saleDate}`;
  const runner =
    refreshRunner ??
    (async (targetDate: string) => {
      const freshTelemetry = await getTelemetryDataUncoalesced(true, targetDate);
      if (freshTelemetry) {
        try {
          const evidencePack = buildRecommendationEvidencePack(freshTelemetry);
          const p1Recommendations = evidencePack.baseline_recommendations.filter((r) =>
            String(r.priority || '').trim().toUpperCase().startsWith('P1'),
          );
          const reconciled = await reconcileActionLedger({
            saleDate: targetDate,
            p1Recommendations,
            stationRows: freshTelemetry.all_stations || [],
            tmRows: freshTelemetry.tm_summary || [],
            store: createPgActionLedgerStore(),
          });
          freshTelemetry.action_ledger = reconciled.bannerSummary;
        } catch (ledgerErr: any) {
          console.warn(`[ACTION LEDGER] Post-ingest reconciliation warning: ${ledgerErr.message}`);
        }
        scheduleAutoRecommendationWarmup(freshTelemetry, true);
      }
      return freshTelemetry;
    });

  const task = new Promise<void>((resolve) => setImmediate(resolve))
    .then(() => runner(saleDate))
    .catch((err: any) => {
      console.warn(`[POST-INGEST REFRESH] Background telemetry refresh warning: ${err?.message || err}`);
      return null;
    })
    .finally(() => {
      if (telemetryInFlight.get(key) === task) {
        telemetryInFlight.delete(key);
      }
    });

  telemetryInFlight.set(key, task);
  return task;
}

async function getTelemetryDataUncoalesced(forceRefresh = false, requestedDate?: string) {
  const isConnected = await testDbConnection(forceRefresh);
  if (!isConnected) {
    invalidateAllTelemetryCaches();
    return null;
  }

  const now = Date.now();
  const isCustomDate = Boolean(requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate));
  const lookupKey = isCustomDate ? requestedDate! : latestTelemetryDateKey;
  if (!forceRefresh && lookupKey) {
    const hit = telemetryCacheByDate.get(lookupKey);
    if (hit && now - hit.loadedAt < TELEMETRY_CACHE_DURATION_MS) {
      telemetryCacheByDate.delete(lookupKey);
      telemetryCacheByDate.set(lookupKey, hit);
      return hit.data;
    }
  }

  const dbAudit = await getDbAuditReport();
  const loadedTelemetry = await loadFromDatabase(isCustomDate ? requestedDate : undefined);

  if (!loadedTelemetry) {
    console.error('[DATABASE] Unable to load telemetry from PostgreSQL table sale_tracker.');
    return null;
  }

  const isPostgresSource = loadedTelemetry.source_file === 'PostgreSQL Database (sale_tracker)';
  const isExternalDatabaseConnected = dbAudit.connected && dbAudit.engine === 'external';
  const isHistoricalInspection = Boolean(isCustomDate && dbAudit.latest_date && loadedTelemetry.date !== dbAudit.latest_date);
  const hasDiscrepancy = Boolean(
    !isExternalDatabaseConnected ||
    (!isPostgresSource && isExternalDatabaseConnected) ||
    (!isHistoricalInspection && isExternalDatabaseConnected && dbAudit.latest_date && dbAudit.latest_date !== loadedTelemetry.date) ||
    (!isHistoricalInspection && isExternalDatabaseConnected && dbAudit.latest_date_stations && dbAudit.latest_date_stations !== loadedTelemetry.stations_total)
  );

  let discrepancyReason = isHistoricalInspection
    ? `Inspecting historical operating date ${loadedTelemetry.date} (latest database date is ${dbAudit.latest_date}).`
    : 'UI data is loaded from PostgreSQL table sale_tracker.';
  if (!isPostgresSource) {
    discrepancyReason = 'Telemetry source does not match the configured PostgreSQL table.';
  } else if (hasDiscrepancy) {
    discrepancyReason = `Discrepancy detected: UI is displaying date ${loadedTelemetry.date} (${loadedTelemetry.stations_total} stations, ${loadedTelemetry.total_sale_qty} L), but DB max date is ${dbAudit.latest_date} (${dbAudit.latest_date_stations} stations, ${dbAudit.latest_date_sale_qty} L).`;
  }

  loadedTelemetry.db_diagnostics = {
    ...dbAudit,
    active_source: 'PostgreSQL',
    discrepancy_analysis: {
      has_discrepancy: hasDiscrepancy,
      reason: discrepancyReason,
      ui_date: loadedTelemetry.date,
      db_date: dbAudit.latest_date,
      ui_station_count: loadedTelemetry.stations_total,
      db_station_count: dbAudit.latest_date_stations,
      ui_volume: loadedTelemetry.total_sale_qty,
      db_volume: dbAudit.latest_date_sale_qty,
    },
  };

  // Log the full verification banner on startup or whenever active date / row count / discrepancy state changes
  const verificationKey = `${loadedTelemetry.date}:${dbAudit.total_rows}:${dbAudit.latest_date}:${hasDiscrepancy}`;
  if (verificationKey !== lastLoggedDbVerificationKey) {
    lastLoggedDbVerificationKey = verificationKey;
    console.log(`\n======================================================`);
    console.log(`[DATABASE CONNECTION & QUERY VERIFICATION]`);
    console.log(`Connection String : ${dbAudit.connection_string}`);
    console.log(`Database Host     : ${dbAudit.host} / ${dbAudit.database}`);
    console.log(`Database User     : ${dbAudit.user}`);
    console.log(`Database Status   : ${dbAudit.connected ? 'ONLINE (PostgreSQL)' : 'OFFLINE'}`);
    console.log(`Active UI Source  : ${loadedTelemetry.source_file}`);
    if (dbAudit.connected) {
      console.log(`Total Rows in DB  : ${dbAudit.total_rows} (${dbAudit.distinct_days || 0} distinct days, ${dbAudit.distinct_stations || 0} stations)`);
      console.log(`Date Range in DB  : ${dbAudit.min_date} to ${dbAudit.max_date}`);
      console.log(`Latest DB Date    : ${dbAudit.latest_date} (${dbAudit.latest_date_stations} stations, ${dbAudit.latest_date_sale_qty?.toLocaleString()} L)`);
      console.log(`UI Rendered Stats : ${loadedTelemetry.date} (${loadedTelemetry.stations_total} stations, ${loadedTelemetry.total_sale_qty.toLocaleString()} L)`);
    }
    console.log(`Discrepancy Audit : ${discrepancyReason}`);
    console.log(`======================================================\n`);
  }

  setTelemetryCacheEntry(loadedTelemetry.date, loadedTelemetry, !isHistoricalInspection);
  if (!isHistoricalInspection) {
    scheduleAutoRecommendationWarmup(loadedTelemetry);
  }
  return loadedTelemetry;
}

const loginRateLimiter = createRateLimiter({
  windowMs: 15 * 60_000,
  max: Number(process.env.RATE_LIMIT_LOGIN_MAX || 40),
  keyGenerator: (req) => `login:${req.ip || req.socket.remoteAddress || 'unknown'}:${String(req.body?.username || '').trim().toLowerCase()}`,
});

const refreshRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.RATE_LIMIT_REFRESH_MAX || (process.env.E2E_IPC_BRIDGE === '1' ? 500 : 30)),
  skip: (req) => req.query.refresh !== 'true' && !req.path.startsWith('/api/recommendations'),
});

const apiWriteRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.RATE_LIMIT_WRITE_MAX || (process.env.E2E_IPC_BRIDGE === '1' ? 1000 : 120)),
  skip: (req) => req.method === 'GET' || req.method === 'HEAD',
});

// Unauthenticated Health & Readiness Endpoints
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    uptimeSec: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/readyz', async (_req: Request, res: Response) => {
  try {
    await query('SELECT 1 AS ready');
    res.json({ status: 'ready', db: 'up', timestamp: new Date().toISOString() });
  } catch (err: any) {
    res.status(503).json({
      status: 'degraded',
      db: 'down',
      error: err?.message || 'Database unavailable',
    });
  }
});

// Official Meta WhatsApp Cloud API Webhook (token + HMAC verified, no browser session)
app.get('/api/webhooks/whatsapp', (req: Request, res: Response) => {
  const mode = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const expected = (process.env.WHATSAPP_CLOUD_VERIFY_TOKEN || WHATSAPP_CLOUD_VERIFY_TOKEN || '').trim();
  if (mode === 'subscribe' && expected && token === expected) {
    res.status(200).send(challenge);
    return;
  }
  res.status(403).json({ error: 'Webhook verification failed.' });
});

app.post('/api/webhooks/whatsapp', async (req: Request, res: Response) => {
  const rawBody: Buffer | string = (req as any).rawBody || JSON.stringify(req.body || {});
  const sig = req.get('x-hub-signature-256');
  if (!verifyMetaWebhookSignature(rawBody, sig)) {
    res.status(403).json({ error: 'Invalid Meta webhook HMAC signature.' });
    return;
  }
  try {
    const processed = await processCloudWebhookPayload(req.body);
    res.status(200).json({ received: true, processed });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Webhook processing error.' });
  }
});

// Multi-User Authentication & Admin User/Audit Routes
app.get('/api/auth/session', (req: Request, res: Response) => {
  const user: AuthenticatedUser | null = (req as any).authUser || null;
  const csrfToken: string | null = (req as any).csrfToken || null;
  res.json({
    authenticated: Boolean(user),
    user,
    csrfToken,
    dbAuthMigrated: isDbAuthMigrated(),
  });
});

app.post('/api/auth/login', loginRateLimiter, async (req: Request, res: Response) => {
  if (!isTrustedOriginHeader(req.get('origin'), req.get('host'))) {
    res.status(403).json({ error: 'Cross-origin login rejected.' });
    return;
  }
  const { username, password } = req.body || {};
  const outcome = await loginWithPassword({
    username: String(username || ''),
    password: String(password || ''),
    ipAddress: req.ip || req.socket.remoteAddress || null,
    userAgent: req.get('user-agent') || null,
  });
  if (!outcome.ok) {
    const errRes = outcome as { ok: false; status: number; error: string };
    res.status(errRes.status).json({ error: errRes.error });
    return;
  }
  setAuthCookie(req, res, outcome.rawToken, outcome.maxAgeSec);
  res.json({
    success: true,
    user: outcome.user,
    csrfToken: outcome.csrfToken,
    dbAuthMigrated: isDbAuthMigrated(),
  });
});

app.post('/api/auth/logout', requireAuth, requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  const rawToken: string | undefined = (req as any).sessionRawToken;
  await revokeSession(rawToken);
  clearAuthCookie(req, res);
  recordAuditLog({
    userId: user.id,
    username: user.username,
    userRole: user.role,
    action: 'AUTH_LOGOUT',
    ipAddress: req.ip || req.socket.remoteAddress || null,
  });
  res.json({ success: true });
});

app.post('/api/auth/change-password', requireAuth, requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  const rawToken: string | undefined = (req as any).sessionRawToken;
  const { currentPassword, newPassword } = req.body || {};
  const outcome = await changeOwnPassword({
    userId: user.id,
    currentPassword: String(currentPassword || ''),
    newPassword: String(newPassword || ''),
    currentRawToken: rawToken,
  });
  if (!outcome.ok) {
    const errRes = outcome as { ok: false; status: number; error: string };
    res.status(errRes.status).json({ error: errRes.error });
    return;
  }
  recordAuditLog({
    userId: user.id,
    username: user.username,
    userRole: user.role,
    action: 'PASSWORD_CHANGED',
    targetType: 'app_users',
    targetId: String(user.id),
    ipAddress: req.ip || req.socket.remoteAddress || null,
  });
  res.json({ success: true, message: 'Password updated successfully.' });
});

app.get('/api/admin/users', requireAuth, requireRole(['ADMIN']), async (_req: Request, res: Response) => {
  try {
    const users = await listUsersForAdmin();
    res.json({ users, roles: Array.from(ALL_USER_ROLES) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load users.' });
  }
});

app.post('/api/admin/users', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  const admin: AuthenticatedUser = (req as any).authUser;
  try {
    const { username, displayName, email, password, role, assignedStates, assignedTm, mustChangePassword } =
      req.body || {};
    const created = await createUserByAdmin({
      username: String(username || ''),
      displayName: String(displayName || ''),
      email: typeof email === 'string' ? email : null,
      password: String(password || ''),
      role: String(role || '') as UserRole,
      assignedStates: Array.isArray(assignedStates) ? assignedStates : [],
      assignedTm: typeof assignedTm === 'string' ? assignedTm : null,
      mustChangePassword: mustChangePassword !== undefined ? Boolean(mustChangePassword) : true,
    });
    recordAuditLog({
      userId: admin.id,
      username: admin.username,
      userRole: admin.role,
      action: 'USER_CREATED',
      targetType: 'app_users',
      targetId: String(created.id),
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { createdUsername: created.username, role: created.role },
    });
    res.status(201).json({ success: true, user: created });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to create user.' });
  }
});

app.patch('/api/admin/users/:id', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  const admin: AuthenticatedUser = (req as any).authUser;
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }
  try {
    const { displayName, email, role, assignedStates, assignedTm, isActive, password, mustChangePassword } =
      req.body || {};
    const updated = await updateUserByAdmin(targetId, {
      ...(displayName !== undefined ? { displayName: String(displayName) } : {}),
      ...(email !== undefined ? { email: typeof email === 'string' ? email : null } : {}),
      ...(role !== undefined ? { role: String(role) as UserRole } : {}),
      ...(assignedStates !== undefined ? { assignedStates: Array.isArray(assignedStates) ? assignedStates : [] } : {}),
      ...(assignedTm !== undefined ? { assignedTm: typeof assignedTm === 'string' ? assignedTm : null } : {}),
      ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
      ...(password !== undefined && password !== '' ? { password: String(password) } : {}),
      ...(mustChangePassword !== undefined ? { mustChangePassword: Boolean(mustChangePassword) } : {}),
    });
    recordAuditLog({
      userId: admin.id,
      username: admin.username,
      userRole: admin.role,
      action: 'USER_UPDATED',
      targetType: 'app_users',
      targetId: String(targetId),
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { updatedUsername: updated.username, role: updated.role, isActive: updated.isActive },
    });
    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to update user.' });
  }
});

app.get('/api/admin/audit-logs', requireAuth, requireRole(['ADMIN']), async (req: Request, res: Response) => {
  try {
    const limit = Number(req.query.limit || 200);
    const logs = await listAuditLogs(Number.isFinite(limit) ? limit : 200);
    res.json({ logs });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to load audit logs.' });
  }
});

app.use('/api', apiWriteRateLimiter);

// Dedicated DB Verification endpoint (ADMIN only)
app.get('/api/db-verify', requireAuth, requireRole(['ADMIN']), async (_req: Request, res: Response) => {
  try {
    const audit = await getDbAuditReport(true);
    res.json(audit);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/telemetry', requireAuth, refreshRateLimiter, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const forceRefresh = req.query.refresh === 'true';
    const requestedDate = typeof req.query.date === 'string' ? req.query.date.trim() : undefined;
    const data = await getTelemetryData(forceRefresh, requestedDate);
    if (!data) {
      console.warn(`[API] GET ${req.url} - PostgreSQL telemetry unavailable`);
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable. Verify the database connection and ensure sale_tracker contains data.' });
      return;
    }
    res.json(scopeTelemetryForUser(data, user));
  } catch (err: any) {
    console.error(`[API] GET ${req.url} - Fatal Error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/telemetry/invalidate', requireAuth, requireRole(['ADMIN']), requireCsrf, (_req: Request, res: Response) => {
  invalidateAllTelemetryCaches();
  res.json({ success: true, message: 'Telemetry cache invalidated.' });
});

app.get('/api/targets/tm-daily', requireAuth, async (req: Request, res: Response) => {
  try {
    if (req.query.refresh === 'true') {
      invalidateTmTargetDailyCache();
    }
    const summary = await loadTmTargetDailyFromFile(
      path.join(PROJECT_ROOT, 'TM Target Daily.xlsx'),
    );
    if (!summary) {
      res.status(404).json({ error: 'TM Target Daily.xlsx was not found in the workspace root.' });
      return;
    }
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/targets/tm-daily/upload', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const { base64Data } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') {
      res.status(400).json({ error: 'Missing Excel file payload.' });
      return;
    }
    const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    const buffer = Buffer.from(cleanBase64, 'base64');
    const summary = await uploadTmTargetDailyBuffer(
      buffer,
      path.join(PROJECT_ROOT, 'TM Target Daily.xlsx'),
    );
    invalidateAllTelemetryCaches();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'TM_TARGETS_UPLOADED',
      targetType: 'settings',
      targetId: 'tm_target_daily_cached',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { periodLabel: summary.periodLabel, stationCount: summary.stationCount },
    });
    res.json({ success: true, ...summary });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/settings/benchmarks', requireAuth, async (_req: Request, res: Response) => {
  try {
    const excelSummary = await loadTmTargetDailyFromFile(
      path.join(PROJECT_ROOT, 'TM Target Daily.xlsx'),
    ).catch(() => null);
    const savedMeta = await loadAppSettingWithMeta('sales_benchmarks', {
      tmTargets: {} as Record<string, number>,
      stationTargets: {} as Record<string, number>,
      mtimeMs: 0,
    });
    const saved = savedMeta.value;
    const excelIsNewer = !saved.mtimeMs || (excelSummary && excelSummary.mtimeMs >= saved.mtimeMs);
    const positiveExcelStationTargets = Object.fromEntries(
      Object.entries(excelSummary?.stationTargetsByErp ?? {}).filter(([, val]) => val > 0),
    );
    const tmTargets = excelIsNewer
      ? { ...(saved.tmTargets || {}), ...(excelSummary?.tmAvgStationTargets || {}) }
      : { ...(excelSummary?.tmAvgStationTargets || {}), ...(saved.tmTargets || {}) };
    const stationTargets = excelIsNewer
      ? { ...(saved.stationTargets || {}), ...positiveExcelStationTargets }
      : { ...positiveExcelStationTargets, ...(saved.stationTargets || {}) };

    res.json({
      tmTargets,
      tmTotalTargets: excelSummary?.tmTotalDailyTargets ?? {},
      stationTargets,
      sourceFile: excelSummary?.sourceFile ?? 'TM Target Daily.xlsx',
      periodLabel: excelSummary?.periodLabel ?? 'Monthly Avg. Daily Target',
      updatedAt: savedMeta.updatedAt ?? excelSummary?.updatedAt ?? null,
      updatedBy: savedMeta.updatedBy ?? null,
      version: savedMeta.version,
      mtimeMs: excelSummary?.mtimeMs ?? saved.mtimeMs ?? 0,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/settings/benchmarks', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const expectedVersion =
      req.body?.expectedVersion !== undefined && Number.isFinite(Number(req.body.expectedVersion))
        ? Number(req.body.expectedVersion)
        : undefined;

    if (req.body?.resetToExcel === true) {
      invalidateTmTargetDailyCache();
      const excelSummary = await loadTmTargetDailyFromFile(
        path.join(PROJECT_ROOT, 'TM Target Daily.xlsx'),
      );
      const positiveExcelStationTargets = Object.fromEntries(
        Object.entries(excelSummary?.stationTargetsByErp ?? {}).filter(([, val]) => val > 0),
      );
      const payload = {
        tmTargets: excelSummary?.tmAvgStationTargets ?? {},
        stationTargets: positiveExcelStationTargets,
        mtimeMs: excelSummary?.mtimeMs ?? Date.now(),
      };
      const savedMeta = await saveAppSettingWithMeta('sales_benchmarks', payload, {
        expectedVersion,
        updatedBy: user.username,
      });
      invalidateAllTelemetryCaches();
      recordAuditLog({
        userId: user.id,
        username: user.username,
        userRole: user.role,
        action: 'BENCHMARKS_RESET_TO_EXCEL',
        targetType: 'settings',
        targetId: 'sales_benchmarks',
        ipAddress: req.ip || req.socket.remoteAddress || null,
      });
      res.json({
        success: true,
        ...payload,
        version: savedMeta.version,
        tmTotalTargets: excelSummary?.tmTotalDailyTargets ?? {},
        periodLabel: excelSummary?.periodLabel ?? 'Monthly Avg. Daily Target',
      });
      return;
    }

    const { tmTargets, stationTargets } = req.body || {};
    const currentMeta = await loadAppSettingWithMeta('sales_benchmarks', {
      tmTargets: {} as Record<string, number>,
      stationTargets: {} as Record<string, number>,
      mtimeMs: 0,
    });
    const validTmTargets: Record<string, number> = { ...(currentMeta.value?.tmTargets || {}) };
    const validStationTargets: Record<string, number> = { ...(currentMeta.value?.stationTargets || {}) };
    if (tmTargets && typeof tmTargets === 'object' && !Array.isArray(tmTargets)) {
      for (const [k, v] of Object.entries(tmTargets)) {
        const num = Number(v);
        if (Number.isFinite(num) && num > 0) validTmTargets[k] = num;
      }
    }
    if (stationTargets && typeof stationTargets === 'object' && !Array.isArray(stationTargets)) {
      for (const [k, v] of Object.entries(stationTargets)) {
        const num = Number(v);
        if (Number.isFinite(num) && num > 0) validStationTargets[k] = num;
      }
    }
    const payload = {
      tmTargets: validTmTargets,
      stationTargets: validStationTargets,
      mtimeMs: Date.now(),
    };
    const savedMeta = await saveAppSettingWithMeta('sales_benchmarks', payload, {
      expectedVersion,
      updatedBy: user.username,
    });
    invalidateAllTelemetryCaches();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'BENCHMARKS_UPDATED',
      targetType: 'settings',
      targetId: 'sales_benchmarks',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { tmCount: Object.keys(validTmTargets).length, stationCount: Object.keys(validStationTargets).length },
    });
    res.json({ success: true, ...payload, version: savedMeta.version });
  } catch (err: any) {
    if (err instanceof SettingsVersionConflictError) {
      res.status(409).json({ error: err.message, currentVersion: err.currentVersion });
      return;
    }
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/email/status', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), (_req: Request, res: Response) => {
  res.json({
    ...getEmailConfigStatus(),
    scheduleLabel: EMAIL_SCHEDULE_LABEL,
  });
});

app.post('/api/email/config', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const { senderEmail, recipientEmails, ccEmails, appPassword } = req.body || {};
    const sender = typeof senderEmail === 'string' ? senderEmail.trim() : '';
    const recipients = typeof recipientEmails === 'string'
      ? recipientEmails.split(',').map((e: string) => e.trim()).filter(Boolean)
      : [];
    const ccList = typeof ccEmails === 'string'
      ? ccEmails.split(',').map((e: string) => e.trim()).filter(Boolean)
      : undefined;
    if (sender && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) {
      res.status(400).json({ error: 'Invalid Sender Gmail address.' });
      return;
    }
    if (recipients.some((e: string) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
      res.status(400).json({ error: 'One or more recipient email addresses are invalid.' });
      return;
    }
    if (ccList && ccList.some((e: string) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
      res.status(400).json({ error: 'One or more CC email addresses are invalid.' });
      return;
    }
    saveRuntimeEmailConfig({
      senderEmail: sender,
      recipientEmails: recipients.join(', '),
      ...(ccList !== undefined ? { ccEmails: ccList.join(', ') } : {}),
      appPassword: typeof appPassword === 'string' && appPassword.trim() ? appPassword.trim() : undefined,
    }, user.username);
    await flushPendingSettingsWrites();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'EMAIL_CONFIG_UPDATED',
      targetType: 'settings',
      targetId: 'email_config',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { senderEmail: sender, recipientCount: recipients.length },
    });
    res.json({
      ...getEmailConfigStatus(),
      scheduleLabel: EMAIL_SCHEDULE_LABEL,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Closed-loop Tanker & Zero-Sale Station Action Status Tracker
export interface StationActionRecord {
  status: 'Open' | 'Tanker Dispatched' | 'Dispenser Maintenance' | 'Stock Confirmed' | 'Resolved';
  note: string;
  updatedAt: string;
  version?: number;
  updatedBy?: string;
}

app.get('/api/station-actions', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : getLatestCachedDate() || new Date().toISOString().slice(0, 10);
    const actions = await loadStationActionsForDate(requestedDate);
    if (user.role === 'ADMIN' || user.role === 'EXECUTIVE') {
      res.json({ date: requestedDate, actions });
      return;
    }
    const telemetry = await getTelemetryData(false, requestedDate).catch(() => null);
    if (!telemetry?.all_stations) {
      res.json({ date: requestedDate, actions });
      return;
    }
    const allowedErps = new Set(
      scopeTelemetryForUser(telemetry, user).all_stations.map((s) => s.erp_code.trim().toUpperCase()),
    );
    const scopedActions: Record<string, StationActionRecord> = {};
    for (const [erp, entry] of Object.entries(actions)) {
      if (allowedErps.has(erp.trim().toUpperCase())) {
        scopedActions[erp] = entry;
      }
    }
    res.json({ date: requestedDate, actions: scopedActions });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/station-actions', requireAuth, requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const { date, erp_code, status, note, expectedVersion } = req.body || {};
    const dateKey = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date
      : getLatestCachedDate() || new Date().toISOString().slice(0, 10);
    const code = String(erp_code || '').trim().toUpperCase();
    if (!code) {
      res.status(400).json({ error: 'Station ERP code is required.' });
      return;
    }

    if (user.role !== 'ADMIN' && user.role !== 'EXECUTIVE') {
      const telemetry = await getTelemetryData(false, dateKey).catch(() => null);
      const station = telemetry?.all_stations?.find(
        (s: StationRecord) => s.erp_code.trim().toUpperCase() === code,
      );
      if (!station || !canUserAccessStation(user, station)) {
        res.status(403).json({ error: `Access denied to update station ${code}.` });
        return;
      }
    }

    const allowedStatuses = new Set(['Open', 'Tanker Dispatched', 'Dispenser Maintenance', 'Stock Confirmed', 'Resolved']);
    const normalizedStatus = (allowedStatuses.has(status) ? status : 'Open') as StationActionRecord['status'];
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 200) : '';
    const nowIso = new Date().toISOString();
    const expectedVer =
      expectedVersion !== undefined && Number.isFinite(Number(expectedVersion))
        ? Number(expectedVersion)
        : undefined;

    let savedEntry: StationActionRecord | null = null;

    if (isLoaderConfigured()) {
      try {
        const existingRows = await query<{ version: number; note: string }>(
          'SELECT version, note FROM public.station_actions WHERE sale_date = $1::date AND erp_code = $2 LIMIT 1',
          [dateKey, code],
        );
        const finalNote = typeof note === 'string' ? cleanNote : (existingRows[0]?.note || '');
        if (existingRows.length > 0) {
          const currentVer = Number(existingRows[0].version || 1);
          if (expectedVer !== undefined && currentVer !== expectedVer) {
            res.status(409).json({
              error: `Station ${code} action was updated by another user (current version: ${currentVer}). Refresh and retry.`,
              currentVersion: currentVer,
            });
            return;
          }
          const updated = await queryLoader<{
            status: StationActionRecord['status'];
            note: string;
            version: number;
            updated_by: string | null;
            updated_at: string;
          }>(
            `UPDATE public.station_actions
             SET status = $3, note = $4, version = $5, updated_by = $6, updated_at = NOW()
             WHERE sale_date = $1::date AND erp_code = $2 AND version = $7
             RETURNING status, note, version, updated_by, updated_at`,
            [dateKey, code, normalizedStatus, finalNote, currentVer + 1, user.username, currentVer],
          );
          if (updated.length === 0) {
            res.status(409).json({ error: `Concurrent modification detected for station ${code}. Refresh and retry.` });
            return;
          }
          savedEntry = {
            status: updated[0].status,
            note: updated[0].note,
            version: Number(updated[0].version),
            updatedBy: updated[0].updated_by || user.username,
            updatedAt: updated[0].updated_at || nowIso,
          };
        } else {
          const inserted = await queryLoader<{
            status: StationActionRecord['status'];
            note: string;
            version: number;
            updated_by: string | null;
            updated_at: string;
          }>(
            `INSERT INTO public.station_actions (sale_date, erp_code, status, note, version, updated_by, updated_at)
             VALUES ($1::date, $2, $3, $4, 1, $5, NOW())
             RETURNING status, note, version, updated_by, updated_at`,
            [dateKey, code, normalizedStatus, finalNote, user.username],
          );
          savedEntry = {
            status: inserted[0]?.status || normalizedStatus,
            note: inserted[0]?.note || finalNote,
            version: Number(inserted[0]?.version || 1),
            updatedBy: inserted[0]?.updated_by || user.username,
            updatedAt: inserted[0]?.updated_at || nowIso,
          };
        }
      } catch (err: any) {
        const codeErr = String(err?.code || '');
        if (codeErr !== '42P01' && !/relation\s+"?(?:public\.)?station_actions"?\s+does not exist/i.test(String(err?.message || ''))) {
          throw err;
        }
      }
    }

    if (!savedEntry) {
      const storeMeta = await loadAppSettingWithMeta<Record<string, Record<string, StationActionRecord>>>(
        'station_action_tracker',
        {},
        true,
      );
      const store = storeMeta.value || {};
      const dateMap = { ...(store[dateKey] || {}) };
      const existing = dateMap[code];
      const nextVer = (existing?.version ?? 0) + 1;
      if (expectedVer !== undefined && existing?.version !== undefined && existing.version !== expectedVer) {
        res.status(409).json({
          error: `Station ${code} action was updated by another user (current version: ${existing.version}).`,
          currentVersion: existing.version,
        });
        return;
      }
      savedEntry = {
        status: normalizedStatus,
        note: typeof note === 'string' ? cleanNote : (existing?.note || ''),
        updatedAt: nowIso,
        version: nextVer,
        updatedBy: user.username,
      };
      dateMap[code] = savedEntry;
      const nextStore: Record<string, Record<string, StationActionRecord>> = { ...store, [dateKey]: dateMap };
      const sortedDates = Object.keys(nextStore).sort();
      while (sortedDates.length > 45) {
        const oldest = sortedDates.shift();
        if (oldest) delete nextStore[oldest];
      }
      await saveAppSetting('station_action_tracker', nextStore, user.username);
    }

    invalidateAllTelemetryCaches();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'STATION_ACTION_UPDATED',
      targetType: 'station_actions',
      targetId: `${dateKey}:${code}`,
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { status: savedEntry.status, version: savedEntry.version },
    });
    res.json({ success: true, date: dateKey, erp_code: code, entry: savedEntry });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Territory Manager WhatsApp Directory & Personalized Brief Dispatch
app.get('/api/tm-contacts', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), async (_req: Request, res: Response) => {
  try {
    const meta = await loadAppSettingWithMeta<{
      contacts: Record<string, string>;
      autoSendDaily: boolean;
      autoOnlyBelowTarget: boolean;
    }>('tm_whatsapp_contacts', {
      contacts: {},
      autoSendDaily: false,
      autoOnlyBelowTarget: true,
    });
    res.json({ ...meta.value, version: meta.version, updatedBy: meta.updatedBy });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tm-contacts', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const { contacts, autoSendDaily, autoOnlyBelowTarget, expectedVersion } = req.body || {};
    const sanitized: Record<string, string> = {};
    if (contacts && typeof contacts === 'object' && !Array.isArray(contacts)) {
      for (const [tmName, rawPhone] of Object.entries(contacts)) {
        const cleanTm = String(tmName).trim();
        const rawStr = String(rawPhone ?? '').trim();
        if (!cleanTm || !rawStr) continue;
        const parsed = parseRecipientNumbers(rawStr);
        if (parsed.length > 0) {
          sanitized[cleanTm] = parsed[0];
        }
      }
    }
    const payload = {
      contacts: sanitized,
      autoSendDaily: Boolean(autoSendDaily),
      autoOnlyBelowTarget: autoOnlyBelowTarget !== undefined ? Boolean(autoOnlyBelowTarget) : true,
    };
    const savedMeta = await saveAppSettingWithMeta('tm_whatsapp_contacts', payload, {
      expectedVersion:
        expectedVersion !== undefined && Number.isFinite(Number(expectedVersion))
          ? Number(expectedVersion)
          : undefined,
      updatedBy: user.username,
    });
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'TM_CONTACTS_UPDATED',
      targetType: 'settings',
      targetId: 'tm_whatsapp_contacts',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { tmCount: Object.keys(sanitized).length, autoSendDaily: payload.autoSendDaily },
    });
    res.json({ success: true, ...payload, version: savedMeta.version });
  } catch (err: any) {
    if (err instanceof SettingsVersionConflictError) {
      res.status(409).json({ error: err.message, currentVersion: err.currentVersion });
      return;
    }
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/send-tm-brief', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  if (whatsappSendInProgress) {
    res.status(409).json({ error: 'Another WhatsApp dispatch is currently in progress.' });
    return;
  }
  whatsappSendInProgress = true;
  try {
    const telemetry = await getTelemetryData(false);
    if (!telemetry?.all_stations) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable.' });
      return;
    }
    const periodLabel = telemetry.tm_target_meta?.period_label || 'Monthly Daily Target';
    const tmDirectory = await loadAppSetting<{
      contacts: Record<string, string>;
      autoSendDaily: boolean;
      autoOnlyBelowTarget: boolean;
    }>('tm_whatsapp_contacts', { contacts: {}, autoSendDaily: false, autoOnlyBelowTarget: true });

    const { tm, phone, batchMode } = req.body || {};
    const gamificationByTm = new Map<string, TmGamificationEntry>(
      (telemetry.tm_gamification?.entries || []).map((e: TmGamificationEntry) => [
        e.tm.trim().toLowerCase(),
        e,
      ]),
    );
    const dispatchMsg = async (msgText: string, targets: string[]) =>
      isWorkerClientMode()
        ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'briefing', message: msgText, recipients: targets })).data
        : await sendWhatsAppMessage('briefing', msgText, targets);

    if (batchMode === 'below_target' || batchMode === 'all_mapped') {
      const tmSummaries = new Map<string, any>(
        (telemetry.tm_summary || []).map((t: any) => [t.tm, t]),
      );
      const entries = Object.entries(tmDirectory.contacts || {}).filter(([tmName, p]) => {
        if (!p) return false;
        if (batchMode === 'below_target') {
          const sum = tmSummaries.get(tmName);
          return Boolean(sum && (sum.daily_target || 0) > 0 && sum.total_sale_qty < sum.daily_target);
        }
        return true;
      });
      if (entries.length === 0) {
        res.status(400).json({
          error: batchMode === 'below_target'
            ? 'No mapped TMs are currently below their daily target (or no TM phone numbers are saved yet).'
            : 'No TM phone numbers are configured in the TM WhatsApp Directory yet.',
        });
        return;
      }
      let sentCount = 0;
      for (const [tmName, targetPhone] of entries) {
        const parsed = parseRecipientNumbers(targetPhone);
        if (parsed.length === 0) continue;
        const brief = buildTmPersonalizedWhatsAppBrief(
          tmName,
          telemetry.all_stations,
          telemetry.date,
          periodLabel,
          gamificationByTm.get(tmName.trim().toLowerCase()),
        );
        await dispatchMsg(brief, [parsed[0]]);
        sentCount++;
        if (sentCount < entries.length) {
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
      lastWhatsAppSentAt = Date.now();
      res.json({
        success: true,
        sentCount,
        message: `Dispatched personalized WhatsApp action briefs to ${sentCount} Territory Manager(s).`,
      });
      return;
    }

    const tmName = String(tm || '').trim();
    if (!tmName) {
      res.status(400).json({ error: 'Territory Manager name is required.' });
      return;
    }
    const rawTarget = String(phone || tmDirectory.contacts?.[tmName] || '').trim();
    const parsedPhones = rawTarget ? parseRecipientNumbers(rawTarget) : [];
    if (parsedPhones.length === 0) {
      res.status(400).json({
        error: `No WhatsApp phone number mapped for TM ${tmName}. Open "TM WhatsApp Directory" to assign their 10-digit number.`,
      });
      return;
    }

    const brief = buildTmPersonalizedWhatsAppBrief(
      tmName,
      telemetry.all_stations,
      telemetry.date,
      periodLabel,
      gamificationByTm.get(tmName.trim().toLowerCase()),
    );
    const result = await dispatchMsg(brief, [parsedPhones[0]]);
    lastWhatsAppSentAt = Date.now();
    res.json({
      success: true,
      tm: tmName,
      phone: parsedPhones[0],
      message: `Sent personalized brief to TM ${tmName} (${parsedPhones[0]}): ${result.message}`,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  } finally {
    whatsappSendInProgress = false;
  }
});

// In-App Daily Sales Excel Dry-Run Preview & Transactional Ingestion
app.post('/api/sales/preview', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  try {
    const { fileName, base64Data } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') {
      res.status(400).json({ error: 'Missing Excel file payload.' });
      return;
    }
    const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    const buffer = Buffer.from(cleanBase64, 'base64');
    const preview = await previewSalesWorkbookBuffer(buffer, String(fileName || 'sale.xlsx'));
    res.json(preview);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

export interface SalesIngestRouteDeps {
  ingestWorkbook?: typeof ingestSalesWorkbookBuffer;
  loadVerdictContext?: typeof loadVerdictContextFromDb;
  loadTmTargets?: typeof loadTmTargetDailyFromFile;
  scheduleRefresh?: (saleDate: string) => Promise<any> | void;
}

export function createSalesIngestHandler(deps: SalesIngestRouteDeps = {}) {
  const ingestWorkbook = deps.ingestWorkbook ?? ingestSalesWorkbookBuffer;
  const loadVerdictContext = deps.loadVerdictContext ?? loadVerdictContextFromDb;
  const loadTmTargets = deps.loadTmTargets ?? loadTmTargetDailyFromFile;
  const scheduleRefresh = deps.scheduleRefresh ?? ((saleDate: string) => schedulePostIngestRefresh(saleDate));

  return async (req: Request, res: Response) => {
    const user: AuthenticatedUser | undefined = (req as any).authUser;
    if (!user || user.role !== 'ADMIN') {
      res.status(403).json({ error: 'Sales workbook ingestion requires ADMIN authentication.' });
      return;
    }
    try {
      const startedAtMs = Date.now();
      const { fileName, base64Data, replaceExisting } = req.body || {};
      if (!base64Data || typeof base64Data !== 'string') {
        res.status(400).json({ error: 'Missing Excel file payload.' });
        return;
      }
      const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
      const buffer = Buffer.from(cleanBase64, 'base64');
      const result = await ingestWorkbook(
        buffer,
        String(fileName || 'sale.xlsx'),
        Boolean(replaceExisting),
        { startedAtMs },
      );

      // Compute <5s Instant Ingestion Verdict with PG prior-day + MTD context (zero forecast/Gemini blocking)
      const [verdictCtx, tmTargetDaily] = await Promise.all([
        loadVerdictContext(result.saleDate).catch(() => ({ priorRows: [], mtdByErp: {} })),
        loadTmTargets(path.join(PROJECT_ROOT, 'TM Target Daily.xlsx')).catch(() => null),
      ]);
      const tmMonthlyTargets: Record<string, number> = {};
      if (tmTargetDaily) {
        for (const [tmKey, hist] of Object.entries(tmTargetDaily.tmHistoryByTm || {})) {
          if (hist.monthlyTarget > 0) tmMonthlyTargets[tmKey] = hist.monthlyTarget;
        }
        const yr = Number(result.saleDate.slice(0, 4)) || 2026;
        const mo = Number(result.saleDate.slice(5, 7)) || 11;
        const daysInMo = new Date(Date.UTC(yr, mo, 0)).getUTCDate() || 30;
        for (const [tmKey, dailyTgt] of Object.entries(tmTargetDaily.tmTotalDailyTargets || {})) {
          if (!tmMonthlyTargets[tmKey] && dailyTgt > 0) {
            tmMonthlyTargets[tmKey] = Number((dailyTgt * daysInMo).toFixed(2));
          }
        }
      }
      const verdict = buildIngestionVerdict({
        saleDate: result.saleDate,
        insertedRows: result.insertedRows,
        totalSaleQty: result.totalSaleQty,
        currentRows: result.rows.map((r) => ({
          ...r,
          daily_target: tmTargetDaily?.stationTargetsByErp?.[r.erp_code.trim().toUpperCase()],
        })),
        priorRows: verdictCtx.priorRows,
        mtdByErp: verdictCtx.mtdByErp,
        tmTargets: tmMonthlyTargets,
        startedAtMs,
      });

      invalidateAllTelemetryCaches();
      void scheduleRefresh(result.saleDate);
      recordAuditLog({
        userId: user.id,
        username: user.username,
        userRole: user.role,
        action: 'SALES_INGESTED',
        targetType: 'sale_tracker',
        targetId: result.saleDate,
        ipAddress: req.ip || req.socket.remoteAddress || null,
        details: {
          fileName: result.fileName,
          insertedRows: result.insertedRows,
          replacedRows: result.replacedRows,
          totalSaleQty: result.totalSaleQty,
        },
      });

      // Stamp total HTTP processing time immediately before res.json
      verdict.elapsedMs = Math.max(1, Date.now() - startedAtMs);

      res.json({
        ...result,
        verdict,
        telemetryRefreshPending: true,
        message: `Successfully loaded ${result.insertedRows} station records for ${result.saleDate} (${Math.round(result.totalSaleQty).toLocaleString('en-IN')} L).`,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  };
}

app.post('/api/sales/ingest', requireAuth, requireRole(['ADMIN']), requireCsrf, createSalesIngestHandler());

app.post('/api/alerts/dispatch-now', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const requestedDate =
      typeof req.body?.saleDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.saleDate)
        ? req.body.saleDate
        : undefined;
    const telemetry = await getTelemetryData(false, requestedDate);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable.' });
      return;
    }

    let verdictPayload: IngestionVerdict | null = null;
    if (req.body?.verdict !== undefined && req.body?.verdict !== null) {
      const v = req.body.verdict;
      const isValidVerdict =
        typeof v === 'object' &&
        !Array.isArray(v) &&
        typeof v.saleDate === 'string' &&
        Number.isFinite(Number(v.insertedRows)) &&
        Number.isFinite(Number(v.totalLitres)) &&
        Array.isArray(v.day1ZeroSaleStations) &&
        Array.isArray(v.schemeJumps) &&
        Array.isArray(v.tmMtdMilestones);
      if (!isValidVerdict) {
        res.status(400).json({ error: 'Malformed verdict payload.' });
        return;
      }
      verdictPayload = v as IngestionVerdict;
    }

    const dispatchWhatsApp = async () => {
      const waStatus = getWhatsAppStatus();
      if (!waStatus.enabled) {
        return { ok: false, status: 'disabled', message: 'WhatsApp sending is disabled in .env.' };
      }
      if (!waStatus.connected && !isWorkerClientMode()) {
        return {
          ok: false,
          status: 'disconnected',
          message: 'WhatsApp Web is not connected. Pair WhatsApp or configure gateway to dispatch.',
        };
      }
      const waMessage = verdictPayload
        ? formatIngestionVerdictWhatsApp(verdictPayload)
        : buildExecutiveWhatsAppMessage(telemetry);
      const waResult = isWorkerClientMode()
        ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'briefing', message: waMessage })).data
        : await sendWhatsAppMessage('briefing', waMessage);
      lastWhatsAppSentAt = Date.now();
      return {
        ok: true,
        status: 'sent',
        message: waResult.message,
        recipientCount: waResult.recipientCount,
      };
    };

    const dispatchEmail = async () => {
      if (!isEmailConfigured()) {
        return {
          ok: false,
          status: 'unconfigured',
          message: 'Gmail reporting is not configured.',
        };
      }
      const emailResult = await sendExecutiveBriefing(telemetry);
      lastEmailSentAt = Date.now();
      const ccSuffix = emailResult.ccCount ? ` (+ ${emailResult.ccCount} CC)` : '';
      return {
        ok: true,
        status: 'sent',
        message: `Executive briefing sent to ${emailResult.recipientCount} recipient(s)${ccSuffix}.`,
        recipientCount: emailResult.recipientCount,
        ccCount: emailResult.ccCount,
      };
    };

    const [waSettled, emailSettled] = await Promise.allSettled([dispatchWhatsApp(), dispatchEmail()]);

    const whatsapp =
      waSettled.status === 'fulfilled'
        ? waSettled.value
        : {
            ok: false,
            status: 'error',
            message: waSettled.reason instanceof Error ? waSettled.reason.message : String(waSettled.reason),
          };
    const email =
      emailSettled.status === 'fulfilled'
        ? emailSettled.value
        : {
            ok: false,
            status: 'error',
            message:
              emailSettled.reason instanceof Error ? emailSettled.reason.message : String(emailSettled.reason),
          };

    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'ALERT_DISPATCHED',
      targetType: 'alerts',
      targetId: telemetry.date,
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { whatsappOk: whatsapp.ok, emailOk: email.ok },
    });

    res.json({
      success: Boolean(whatsapp.ok || email.ok),
      saleDate: telemetry.date,
      whatsapp,
      email,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/action-ledger', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : getLatestCachedDate();
    if (user.role === 'ADMIN' || user.role === 'EXECUTIVE') {
      const summary = await loadActionLedgerSummary(requestedDate);
      res.json(summary);
      return;
    }
    const telemetry = await getTelemetryData(false, requestedDate);
    if (telemetry) {
      const scoped = scopeTelemetryForUser(telemetry, user);
      if (scoped.action_ledger) {
        res.json(scoped.action_ledger);
        return;
      }
    }
    const summary = await loadActionLedgerSummary(requestedDate);
    res.json(summary);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Editable Holiday Calendar (.xlsx) API Endpoints
app.get('/api/holidays', requireAuth, (_req: Request, res: Response) => {
  res.json(getHolidayCalendarSummary());
});

app.get('/api/holidays/download', requireAuth, async (_req: Request, res: Response) => {
  try {
    await ensureAndLoadHolidayCalendarExcel();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', 'attachment; filename="Holiday Calendar.xlsx"');
    res.sendFile(HOLIDAY_EXCEL_PATH);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/holidays/upload', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const { base64Data } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') {
      res.status(400).json({ error: 'Missing Excel file payload.' });
      return;
    }
    const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
    const buffer = Buffer.from(cleanBase64, 'base64');
    const summary = await uploadHolidayCalendarBuffer(buffer);
    clearWalkForwardCache();
    invalidateAllTelemetryCaches();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'HOLIDAY_CALENDAR_UPLOADED',
      targetType: 'settings',
      targetId: 'holiday_calendar_entries',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { totalHolidays: summary.totalHolidays },
    });
    res.json({
      success: true,
      ...summary,
      message: `Loaded ${summary.totalHolidays} holidays across ${summary.yearsCovered.join(', ')} into Holiday Calendar.xlsx.`,
    });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// Weekly Executive Board Digest Endpoints (.xlsx, Email, WhatsApp)
app.get('/api/weekly-digest/xlsx', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : undefined;
    const rawTelemetry = await getTelemetryData(false, requestedDate);
    if (!rawTelemetry) {
      res.status(503).send('No telemetry available');
      return;
    }
    const telemetry = scopeTelemetryForUser(rawTelemetry, user);
    const buf = await buildWeeklyBoardWorkbookBuffer(telemetry);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=GO_Gas_Weekly_Board_Digest_${telemetry.date}.xlsx`,
    );
    res.send(buf);
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

app.post('/api/weekly-digest/send-email', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const telemetry = await getTelemetryData(true);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable.' });
      return;
    }
    const summary = telemetry.weekly_digest || computeWeeklyExecutiveDigest(telemetry);
    const workbookBuf = await buildWeeklyBoardWorkbookBuffer(telemetry);
    const pdfBuf = buildExecutivePdfBuffer({
      date: telemetry.date,
      stations: telemetry.all_stations,
      statesSummary: telemetry.states_summary,
      tmSummary: telemetry.tm_summary,
      telemetry,
    });
    const result = await sendWeeklyExecutiveDigest(telemetry, summary, workbookBuf, pdfBuf);
    const ccSuffix = result.ccCount ? ` (+ ${result.ccCount} CC)` : '';
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'WEEKLY_DIGEST_EMAILED',
      targetType: 'email',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { recipientCount: result.recipientCount },
    });
    res.json({
      success: true,
      message: `Weekly Executive Board Digest (.xlsx + .pdf) emailed to ${result.recipientCount} recipient(s)${ccSuffix}.`,
    });
  } catch (err: any) {
    res.status(500).json({ error: `Weekly digest email failed: ${err.message}` });
  }
});

app.post('/api/weekly-digest/send-whatsapp', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const telemetry = await getTelemetryData(true);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable.' });
      return;
    }
    const summary = telemetry.weekly_digest || computeWeeklyExecutiveDigest(telemetry);
    const message = buildWeeklyWhatsAppDigest(summary);
    const result = isWorkerClientMode()
      ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'briefing', message })).data
      : await sendWhatsAppMessage('briefing', message);
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'WEEKLY_DIGEST_WHATSAPP',
      targetType: 'whatsapp',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { recipientCount: result.recipientCount },
    });
    res.json({
      success: true,
      message: `Weekly Board Digest sent via WhatsApp to ${result.recipientCount} recipient(s).`,
    });
  } catch (err: any) {
    res.status(500).json({ error: `Weekly digest WhatsApp failed: ${err.message}` });
  }
});

app.post('/api/email/send', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  if (emailSendInProgress) {
    res.status(409).json({ error: 'An executive briefing email is already being sent.' });
    return;
  }
  if (Date.now() - lastEmailSentAt < EMAIL_SEND_COOLDOWN_SECONDS * 1000) {
    res.status(429).json({ error: `Please wait ${EMAIL_SEND_COOLDOWN_SECONDS} seconds before sending another briefing.` });
    return;
  }

  emailSendInProgress = true;
  try {
    const telemetry = await getTelemetryData(true);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable. The briefing email was not sent.' });
      return;
    }

    const result = await sendExecutiveBriefing(telemetry);
    lastEmailSentAt = Date.now();
    const ccSuffix = result.ccCount ? ` (+ ${result.ccCount} CC)` : '';
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'EXECUTIVE_EMAIL_SENT',
      targetType: 'email',
      targetId: telemetry.date,
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { recipientCount: result.recipientCount },
    });
    res.json({
      message: `Executive briefing sent to ${result.recipientCount} configured recipient(s)${ccSuffix}.`,
      date: telemetry.date,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[EMAIL] Executive briefing send failed: ${message}`);
    res.status(500).json({ error: `Executive briefing email failed: ${message}` });
  } finally {
    emailSendInProgress = false;
  }
});

// WhatsApp API Endpoints
app.get('/api/whatsapp/status', requireAuth, async (_req: Request, res: Response) => {
  if (isWorkerClientMode()) {
    try {
      const workerRes = await callWhatsAppWorker('GET', '/internal/status');
      res.status(workerRes.status).json(workerRes.data);
      return;
    } catch {
      // Fallback to local config visibility
    }
  }
  res.json(getWhatsAppStatus());
});

app.get('/api/whatsapp/logs', requireAuth, requireRole(['ADMIN', 'EXECUTIVE', 'LOGISTICS']), async (_req: Request, res: Response) => {
  if (isWorkerClientMode()) {
    try {
      const workerRes = await callWhatsAppWorker('GET', '/internal/logs');
      res.status(workerRes.status).json(workerRes.data);
      return;
    } catch {
      // Fallback to DB/memory logs
    }
  }
  const dbLogs = await loadWhatsAppDispatchLogsFromDb(25);
  res.json({ logs: dbLogs.length > 0 ? dbLogs : getWhatsAppAuditLog() });
});

app.post('/api/whatsapp/send-briefing', requireAuth, requireRole(['ADMIN', 'EXECUTIVE']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  if (whatsappSendInProgress) {
    res.status(409).json({ error: 'A WhatsApp message is already being dispatched.' });
    return;
  }
  if (Date.now() - lastWhatsAppSentAt < WHATSAPP_SEND_COOLDOWN_SECONDS * 1000) {
    res.status(429).json({ error: `Please wait ${WHATSAPP_SEND_COOLDOWN_SECONDS} seconds before sending another WhatsApp message.` });
    return;
  }

  whatsappSendInProgress = true;
  try {
    const telemetry = await getTelemetryData(true);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable. The WhatsApp briefing was not sent.' });
      return;
    }

    const message = buildExecutiveWhatsAppMessage(telemetry);
    const result = isWorkerClientMode()
      ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'briefing', message })).data
      : await sendWhatsAppMessage('briefing', message);
    lastWhatsAppSentAt = Date.now();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'WHATSAPP_BRIEFING_SENT',
      targetType: 'whatsapp',
      targetId: telemetry.date,
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { recipientCount: result.recipientCount },
    });
    res.json({
      message: result.message,
      recipientCount: result.recipientCount,
      date: telemetry.date,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[WHATSAPP] Briefing send failed: ${message}`);
    res.status(500).json({ error: `WhatsApp briefing failed: ${message}` });
  } finally {
    whatsappSendInProgress = false;
  }
});

app.post('/api/whatsapp/send-dispatch', requireAuth, requireRole(['ADMIN', 'EXECUTIVE', 'LOGISTICS']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  if (whatsappSendInProgress) {
    res.status(409).json({ error: 'A WhatsApp message is already being dispatched.' });
    return;
  }
  if (Date.now() - lastWhatsAppSentAt < WHATSAPP_SEND_COOLDOWN_SECONDS * 1000) {
    res.status(429).json({ error: `Please wait ${WHATSAPP_SEND_COOLDOWN_SECONDS} seconds before sending another WhatsApp message.` });
    return;
  }

  whatsappSendInProgress = true;
  try {
    const telemetry = await getTelemetryData(true);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable. The WhatsApp manifest was not sent.' });
      return;
    }

    const activeDailyBurn = telemetry.all_stations.filter((s: StationRecord) => s.sale_qty > 0);
    const networkDailyBurn = activeDailyBurn.length
      ? activeDailyBurn.reduce((sum: number, s: StationRecord) => sum + s.sale_qty, 0) / activeDailyBurn.length
      : 0;

    const candidates = telemetry.all_stations
      .filter((s: StationRecord) => {
        const isUrgentDip = s.days_left <= 3.5;
        const isOutageRemark = Boolean(s.remark && /stock|licence|breakdown|dry/i.test(s.remark));
        return isUrgentDip || isOutageRemark || s.sale_qty === 0;
      })
      .map((s: StationRecord) => {
        const historicalRows = (telemetry.station_monthly_sales || []).filter((row: any) => row.erp_code === s.erp_code);
        const historyDays = historicalRows.reduce((sum: number, row: any) => sum + row.reporting_days, 0);
        const historicalDailyBurn = historyDays > 0
          ? historicalRows.reduce((sum: number, row: any) => sum + row.sale_qty, 0) / historyDays
          : 0;
        const dailyBurn = s.sale_qty > 0 ? s.sale_qty : historicalDailyBurn || networkDailyBurn;
        const burn3Day = dailyBurn * 3;
        const currentStock = s.closing_dip_in_ltr || 0;
        const { requiredVolumeLtr, tankerLabel: recommendedTanker } = recommendTanker(dailyBurn, currentStock, 3, s.tank_cap);

        let urgency: 'Critical' | 'Warning' | 'Standby' = 'Warning';
        if (s.days_left < 1.5 || s.sale_qty === 0 || /stock/i.test(s.remark || '')) {
          urgency = 'Critical';
        } else if (s.days_left <= 3.0) {
          urgency = 'Warning';
        } else {
          urgency = 'Standby';
        }

        return {
          station: s,
          dailyBurn,
          burn3Day,
          currentStock,
          recommendedTanker,
          recommendedVolumeLtr: requiredVolumeLtr,
          urgency,
        };
      })
      .sort((a: any, b: any) => a.station.days_left - b.station.days_left);

    const message = buildTankerDispatchWhatsAppMessage(telemetry, candidates);
    const result = isWorkerClientMode()
      ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'dispatch', message })).data
      : await sendWhatsAppMessage('dispatch', message);
    lastWhatsAppSentAt = Date.now();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'WHATSAPP_DISPATCH_SENT',
      targetType: 'whatsapp',
      targetId: telemetry.date,
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { recipientCount: result.recipientCount },
    });
    res.json({
      message: result.message,
      recipientCount: result.recipientCount,
      criticalOrders: candidates.filter((c: any) => c.urgency === 'Critical').length,
      date: telemetry.date,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[WHATSAPP] Tanker dispatch send failed: ${message}`);
    res.status(500).json({ error: `WhatsApp tanker dispatch failed: ${message}` });
  } finally {
    whatsappSendInProgress = false;
  }
});

app.post('/api/whatsapp/send-test', requireAuth, requireRole(['ADMIN']), requireCsrf, async (_req: Request, res: Response) => {
  try {
    const testMessage = `*🔔 GO GAS SYSTEM TEST DISPATCH*\nTime: ${new Date().toLocaleString('en-IN')}\nStatus: Telemetry engine operational and connected.`;
    const result = isWorkerClientMode()
      ? (await callWhatsAppWorker('POST', '/internal/send', { type: 'test', message: testMessage })).data
      : await sendWhatsAppMessage('test', testMessage);
    res.json({ message: result.message, recipientCount: result.recipientCount });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: `WhatsApp test failed: ${message}` });
  }
});

app.get('/api/analysis', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const telemetry = await getTelemetryData();
    if (!telemetry) {
      res.status(503).json({ error: 'Telemetry unavailable' });
      return;
    }
    const scoped = scopeTelemetryForUser(telemetry, user);
    if (user.role === 'ADMIN' || user.role === 'EXECUTIVE') {
      res.json((scoped as any).comprehensive_analysis ?? runComprehensiveAnalysis(scoped.all_stations));
      return;
    }
    res.json(runComprehensiveAnalysis(scoped.all_stations));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Report 33: AI Strategic Decision & Growth Potential Advisor (Google Gemini + Proof Verifier)
app.get('/api/recommendations/config', requireAuth, (_req: Request, res: Response) => {
  res.json(getAiAdvisorConfigStatus());
});

app.post('/api/recommendations/config', requireAuth, requireRole(['ADMIN']), requireCsrf, async (req: Request, res: Response) => {
  const user: AuthenticatedUser = (req as any).authUser;
  try {
    const {
      providerPreference,
      geminiApiKey,
      geminiModel,
      autoGenerateOnLoad,
      dailyCallLimit,
    } = req.body || {};
    const status = saveAiAdvisorRuntimeConfig({
      providerPreference: typeof providerPreference === 'string' ? (providerPreference as AiProviderChoice) : undefined,
      geminiApiKey: typeof geminiApiKey === 'string' ? geminiApiKey : undefined,
      geminiModel: typeof geminiModel === 'string' ? geminiModel : undefined,
      autoGenerateOnLoad: typeof autoGenerateOnLoad === 'boolean' ? autoGenerateOnLoad : undefined,
      dailyCallLimit:
        dailyCallLimit !== undefined && Number(dailyCallLimit) >= 1
          ? Number(dailyCallLimit)
          : undefined,
    }, user.username);
    await flushPendingSettingsWrites();
    recordAuditLog({
      userId: user.id,
      username: user.username,
      userRole: user.role,
      action: 'AI_CONFIG_UPDATED',
      targetType: 'settings',
      targetId: 'ai_advisor_config',
      ipAddress: req.ip || req.socket.remoteAddress || null,
      details: { providerPreference: status.providerPreference, model: status.geminiModel },
    });
    res.json(status);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/recommendations', requireAuth, refreshRateLimiter, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate =
      typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : undefined;
    const canForceRefresh = user.role === 'ADMIN' || user.role === 'EXECUTIVE';
    const forceRefresh = canForceRefresh && req.query.refresh === 'true';
    const overrideProvider =
      canForceRefresh &&
      typeof req.query.provider === 'string' &&
      ['gemini', 'deterministic'].includes(req.query.provider)
        ? (req.query.provider as AiProviderChoice)
        : undefined;

    const telemetry = await getTelemetryData(false, requestedDate);
    if (!telemetry) {
      res.status(503).json({ error: 'PostgreSQL telemetry is unavailable.' });
      return;
    }

    const report = await generateExecutiveRecommendations(telemetry, {
      forceRefresh,
      overrideProvider,
    });
    const scopedTelemetry = scopeTelemetryForUser(telemetry, user);
    res.json(scopeRecommendationsForUser(report, user, scopedTelemetry));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/exceptions', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const telemetry = await getTelemetryData();
    if (!telemetry) {
      res.status(503).json({ error: 'Telemetry unavailable' });
      return;
    }
    const scoped = scopeTelemetryForUser(telemetry, user);
    res.json({
      exceptions: getExceptionsView(scoped.all_stations),
      stockouts: scoped.stockout_risk_stations,
      zero_sales: scoped.zero_sale_stations,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/data-status', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const telemetry = await getTelemetryData();
    if (!telemetry) {
      res.status(503).json({ error: 'Telemetry unavailable' });
      return;
    }
    const scoped = scopeTelemetryForUser(telemetry, user);
    res.json(getDataStatusView(scoped.all_stations));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/simulate', requireAuth, requireCsrf, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const telemetry = await getTelemetryData();
    if (!telemetry) {
      res.status(503).json({ error: 'Telemetry unavailable' });
      return;
    }
    const scoped = scopeTelemetryForUser(telemetry, user);
    const inputs = {
      free_sale_reduction_pct: Number(req.body.free_sale_reduction_pct) || 0,
      reopened_zero_sale_stations: Number(req.body.reopened_zero_sale_stations) || 0,
      collection_efficiency_gain_pct: Number(req.body.collection_efficiency_gain_pct) || 0,
      market_demand_growth_pct: Number(req.body.market_demand_growth_pct) || 0,
    };
    const output = simulateWhatIf(scoped.all_stations, inputs);
    res.json(output);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/upload', requireAuth, requireRole(['ADMIN']), requireCsrf, async (_req: Request, res: Response) => {
  res.status(409).json({
    error: 'Direct CSV/multipart uploads are disabled. Use the Daily Sales Upload modal (/api/sales/ingest) or `npm run load-sales`.',
  });
});

function filterStationsFromQuery(stations: StationRecord[], reqQuery: Request['query']): StationRecord[] {
  const state = typeof reqQuery.state === 'string' ? reqQuery.state.trim() : 'ALL';
  const type = typeof reqQuery.type === 'string' ? reqQuery.type.trim() : 'ALL';
  const tm = typeof reqQuery.tm === 'string' ? reqQuery.tm.trim() : 'ALL';
  const coordinator = typeof reqQuery.coordinator === 'string' ? reqQuery.coordinator.trim() : 'ALL';
  const search = typeof reqQuery.search === 'string' ? reqQuery.search.trim().toLowerCase() : '';

  return stations.filter((s) => {
    if (state && state !== 'ALL' && s.state !== state) return false;
    if (type && type !== 'ALL' && s.type !== type) return false;
    if (tm && tm !== 'ALL' && s.tm !== tm) return false;
    if (coordinator && coordinator !== 'ALL' && s.coordinator !== coordinator) return false;
    if (search) {
      const matchCode = s.erp_code.toLowerCase().includes(search);
      const matchName = s.alds_name.toLowerCase().includes(search);
      const matchState = s.state.toLowerCase().includes(search);
      const matchTm = (s.tm || '').toLowerCase().includes(search);
      const matchCoord = (s.coordinator || '').toLowerCase().includes(search);
      const matchType = (s.type || '').toLowerCase().includes(search);
      const matchRemark = (s.remark || '').toLowerCase().includes(search);
      const matchSs = (s.ss_name || '').toLowerCase().includes(search);
      if (!matchCode && !matchName && !matchState && !matchTm && !matchCoord && !matchType && !matchRemark && !matchSs) {
        return false;
      }
    }
    return true;
  });
}

app.get('/api/station/:erpCode/history', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const erpCode = String(req.params.erpCode || '').trim();
    if (!erpCode) {
      res.status(400).json({ error: 'Station ERP code is required.' });
      return;
    }
    if (user.role !== 'ADMIN' && user.role !== 'EXECUTIVE') {
      const telemetry = await getTelemetryData(false).catch(() => null);
      const station = telemetry?.all_stations?.find(
        (s: StationRecord) => s.erp_code.trim().toUpperCase() === erpCode.toUpperCase(),
      );
      if (station && !canUserAccessStation(user, station)) {
        res.status(403).json({ error: `Access denied for station ${erpCode}.` });
        return;
      }
      if (!station && (user.role === 'TM' || user.role === 'STATE_HEAD')) {
        res.status(403).json({ error: `Station ${erpCode} is outside your assigned scope.` });
        return;
      }
    }
    const rows = await query<{
      sale_date: string;
      sale_qty: number;
      collection: number;
      net_total_collection: number;
      new_rate: number;
      erp_rate: number;
      effective_rsp: number;
      closing_dip_in_ltr: number;
      paytm: number;
      free_sale_litres: number;
      remark: string;
    }>(`
      SELECT
        sale_date::text AS sale_date,
        COALESCE(sale_qty, 0)::float AS sale_qty,
        COALESCE(collection, 0)::float AS collection,
        COALESCE(net_total_collection, collection, 0)::float AS net_total_collection,
        COALESCE(new_rate, 0)::float AS new_rate,
        COALESCE(erp_rate, 0)::float AS erp_rate,
        COALESCE(effective_rsp, CASE WHEN sale_qty > 0 THEN COALESCE(net_total_collection, collection, 0) / sale_qty ELSE COALESCE(new_rate, erp_rate, 0) END)::float AS effective_rsp,
        COALESCE(closing_dip_in_ltr, 0)::float AS closing_dip_in_ltr,
        COALESCE(paytm, 0)::float AS paytm,
        COALESCE(free_sale_litres, 0)::float AS free_sale_litres,
        COALESCE(remark, '') AS remark
      FROM sale_tracker
      WHERE UPPER(TRIM(erp_code)) = UPPER(TRIM($1))
      ORDER BY sale_date ASC
    `, [erpCode]);

    let fieldNotes: StationFieldNote[] = [];
    try {
      const noteRows = await query<{
        id: number;
        note_date: string;
        erp_code: string;
        station_name: string | null;
        tm: string | null;
        sender_phone: string;
        sender_role: string;
        command_type: '1' | '2' | 'MY';
        action_status: string | null;
        reason_text: string | null;
        created_at: string;
      }>(
        `SELECT
           id,
           note_date::text AS note_date,
           erp_code,
           station_name,
           tm,
           sender_phone,
           sender_role,
           command_type,
           action_status,
           reason_text,
           created_at::text AS created_at
         FROM public.station_field_notes
         WHERE UPPER(TRIM(erp_code)) = UPPER(TRIM($1))
         ORDER BY note_date DESC, created_at DESC
         LIMIT 25`,
        [erpCode],
      );
      fieldNotes = noteRows.map((n) => ({
        id: n.id,
        note_date: String(n.note_date || '').slice(0, 10),
        erp_code: n.erp_code,
        station_name: n.station_name,
        tm: n.tm,
        sender_phone: n.sender_phone,
        sender_role: n.sender_role,
        command_type: n.command_type,
        action_status: n.action_status,
        reason_text: n.reason_text,
        created_at: n.created_at,
      }));
    } catch {
      fieldNotes = [];
    }

    let latestAction: StationActionRecord | null = null;
    try {
      const dbActionRows = await query<{
        status: StationActionRecord['status'];
        note: string;
        version: number;
        updated_by: string | null;
        updated_at: string;
      }>(
        `SELECT status, note, version, updated_by, updated_at
         FROM public.station_actions
         WHERE UPPER(TRIM(erp_code)) = UPPER(TRIM($1))
         ORDER BY sale_date DESC
         LIMIT 1`,
        [erpCode],
      );
      if (dbActionRows.length > 0) {
        latestAction = {
          status: dbActionRows[0].status,
          note: dbActionRows[0].note || '',
          version: Number(dbActionRows[0].version || 1),
          updatedBy: dbActionRows[0].updated_by || undefined,
          updatedAt: dbActionRows[0].updated_at,
        };
      }
    } catch {
      latestAction = null;
    }
    if (!latestAction) {
      try {
        const actionStore = await loadAppSetting<Record<string, Record<string, StationActionRecord>>>(
          'station_action_tracker',
          {},
        );
        const upperCode = erpCode.toUpperCase();
        const sortedActionDates = Object.keys(actionStore || {}).sort().reverse();
        const latestKey = getLatestCachedDate();
        const preferredDate =
          latestKey && actionStore?.[latestKey]
            ? latestKey
            : sortedActionDates[0];
        if (preferredDate && actionStore?.[preferredDate]) {
          const direct =
            actionStore[preferredDate][erpCode] ??
            Object.entries(actionStore[preferredDate]).find(
              ([k]) => k.trim().toUpperCase() === upperCode,
            )?.[1];
          if (direct) latestAction = direct;
        }
        if (!latestAction) {
          for (const d of sortedActionDates) {
            const found = Object.entries(actionStore[d] || {}).find(
              ([k]) => k.trim().toUpperCase() === upperCode,
            )?.[1];
            if (found) {
              latestAction = found;
              break;
            }
          }
        }
      } catch {
        latestAction = null;
      }
    }

    const redactMoney = user.role === 'LOGISTICS';
    res.json({
      erp_code: erpCode,
      history: rows.map((r) => ({
        date: r.sale_date.slice(0, 10),
        sale_qty: Number(r.sale_qty) || 0,
        collection: redactMoney ? 0 : (Number(r.net_total_collection || r.collection) || 0),
        nominal_rsp: redactMoney ? 0 : (Number(r.new_rate || r.erp_rate) || 0),
        effective_rsp: redactMoney ? 0 : (Number(r.effective_rsp) || 0),
        closing_dip: Number(r.closing_dip_in_ltr) || 0,
        paytm: redactMoney ? 0 : (Number(r.paytm) || 0),
        free_sale_litres: Number(r.free_sale_litres) || 0,
        remark: r.remark || '',
      })),
      field_notes: fieldNotes,
      latest_action: latestAction,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/export/csv', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : undefined;
    const rawTelemetry = await getTelemetryData(false, requestedDate);
    if (!rawTelemetry) {
      res.status(503).send('No data available');
      return;
    }
    const telemetry = scopeTelemetryForUser(rawTelemetry, user);
    const filteredStations = filterStationsFromQuery(telemetry.all_stations, req.query);

    const headers = [
      'ERP Code', 'ALDS Name', 'State', 'TM', 'SS (Supervisor)', 'Coordinator', 'Type', 'Tank Capacity',
      'Sale Qty (L)', 'Daily Target (L)', 'Target Achieved (%)', 'MTD Sold (L)', 'Monthly Target (L)',
      'Required Asking Rate (L/d)', '3M Change (%)', 'Net Collection (Rs)', 'Paytm Digital (Rs)',
      'Cash Collection (Rs)', 'Digital (%)', 'Cash (%)', 'Nominal RSP (Rs)', 'Effective RSP (Rs)',
      'Closing Dip (L)', '7d Rolling Burn (L/d)', 'Days Left', 'Remark', 'Status Band'
    ];

    const rows = filteredStations.map((s: StationRecord) => [
      escapeCsvCell(s.erp_code),
      escapeCsvCell(s.alds_name),
      escapeCsvCell(s.state),
      escapeCsvCell(s.tm),
      escapeCsvCell(s.ss_name || ''),
      escapeCsvCell(s.coordinator),
      escapeCsvCell(s.type),
      escapeCsvCell(s.tank_cap || ''),
      s.sale_qty,
      s.daily_target ?? 0,
      s.target_achievement_pct ?? 0,
      s.mtd_sale_qty ?? s.sale_qty,
      s.monthly_target ?? 0,
      s.required_asking_rate_l_per_day ?? 0,
      s.three_month_change_pct ?? 0,
      s.net_total_collection || s.collection,
      s.paytm || 0,
      s.net_cash_collection || (user.role === 'LOGISTICS' ? 0 : Math.max(0, (s.net_total_collection || s.collection) - (s.paytm || 0))),
      s.digital_pct ?? 0,
      s.cash_pct ?? 0,
      s.new_rate || s.erp_rate,
      s.effective_rsp,
      s.closing_dip_in_ltr,
      s.rolling_7d_burn ?? s.sale_qty,
      s.days_left,
      escapeCsvCell(s.remark || ''),
      escapeCsvCell(s.status_band),
    ]);

    const csvContent = [headers.join(','), ...rows.map((r: any) => r.join(','))].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename=GO_Gas_Sales_${telemetry.date}.csv`);
    res.send(csvContent);
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

app.get('/api/export/xlsx', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : undefined;
    const rawTelemetry = await getTelemetryData(false, requestedDate);
    if (!rawTelemetry) {
      res.status(503).send('No data available');
      return;
    }
    const telemetry = scopeTelemetryForUser(rawTelemetry, user);
    const filteredStations = filterStationsFromQuery(telemetry.all_stations, req.query);
    const filteredCodes = new Set(filteredStations.map((s) => s.erp_code));
    const workbookBuffer = await buildStationWorkbook({
      all_stations: filteredStations,
      states_summary: getStatePeriodView(filteredStations),
      tm_summary: getTMPeriodView(
        filteredStations,
        telemetry.tm_target_meta?.tm_avg_targets,
        telemetry.tm_target_meta?.tm_total_targets,
      ),
      stockout_risk_stations: (telemetry.stockout_risk_stations || []).filter((r: any) => filteredCodes.has(r.code)),
      top_declining_stations: (telemetry.top_declining_stations || []).filter((r: any) => filteredCodes.has(r.code)),
      station_monthly_sales: (telemetry.station_monthly_sales || []).filter((r: any) => filteredCodes.has(r.erp_code)),
    });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=GO_Gas_Executive_Workbook_${telemetry.date}.xlsx`,
    );
    res.send(workbookBuffer);
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

app.get('/api/export/pdf', requireAuth, async (req: Request, res: Response) => {
  try {
    const user: AuthenticatedUser = (req as any).authUser;
    const requestedDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
      ? req.query.date
      : undefined;
    const rawTelemetry = await getTelemetryData(false, requestedDate);
    if (!rawTelemetry) {
      res.status(503).send('No data available');
      return;
    }
    const telemetry = scopeTelemetryForUser(rawTelemetry, user);
    const filteredStations = filterStationsFromQuery(telemetry.all_stations, req.query);
    const pdfBuffer = buildExecutivePdfBuffer({
      date: telemetry.date,
      stations: filteredStations,
      statesSummary: getStatePeriodView(filteredStations),
      tmSummary: getTMPeriodView(
        filteredStations,
        telemetry.tm_target_meta?.tm_avg_targets,
        telemetry.tm_target_meta?.tm_total_targets,
      ),
      telemetry,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=GO_Gas_Executive_Dossier_${telemetry.date}.pdf`,
    );
    res.send(pdfBuffer);
  } catch (err: any) {
    res.status(500).send(err.message);
  }
});

// Vite SSR / middleware integration in dev mode
async function startServer() {
  console.log(`[SERVER] Starting in ${process.env.NODE_ENV || 'development'} mode...`);
  
  if (process.env.NODE_ENV !== 'production') {
    console.log('[SERVER] Initializing Vite middleware...');
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom', // Use custom to prevent Vite from handling SPA fallback for API routes
    });
    app.use(vite.middlewares);
    console.log('[SERVER] Vite middleware active.');
    
    // Transform the SPA entry so Vite can inject its client and React refresh preamble.
    app.get('*', async (req, res, next) => {
      if (req.url.startsWith('/api/')) return next();
      try {
        const template = fs.readFileSync(path.join(PROJECT_ROOT, 'index.html'), 'utf-8');
        const html = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(html);
      } catch (err) {
        if (err instanceof Error) vite.ssrFixStacktrace(err);
        next(err);
      }
    });
  } else {
    // Correctly resolve dist folder relative to the project root
    const distPath = path.join(PROJECT_ROOT, 'dist');
    console.log(`[SERVER] Production mode: Serving static files from ${distPath}`);
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req: Request, res: Response) => {
        if (req.url.startsWith('/api/')) {
          console.warn(`[SERVER] 404 - API route not found in production: ${req.url}`);
          res.status(404).json({ error: 'API route not found' });
          return;
        }
        res.sendFile(path.join(distPath, 'index.html'));
      });
    } else {
      console.error(`[SERVER] CRITICAL: Production build folder not found at ${distPath}.`);
      console.info('[SERVER] Have you run "npm run build" yet?');
    }
  }

  // Final catch-all for anything missed
  app.use((req, res) => {
    if (req.url.startsWith('/api/')) {
      res.status(404).json({ error: `API endpoint ${req.originalUrl} not found` });
    } else {
      res.status(404).send('Not Found');
    }
  });
  app.use(errorHandlerMiddleware);

  const activeCronTasks: Array<{ stop: () => void }> = [];
  const activeIntervals: ReturnType<typeof setInterval>[] = [];
  const watchedPaths: string[] = [];

  server.listen(PORT, () => {
    logInfo('server_started', {
      appName: APP_NAME,
      baseUrl: APP_BASE_URL,
      port: PORT,
      nodeEnv: process.env.NODE_ENV || 'development',
      cronEnabled: CRON_ENABLED,
      cloudApiConfigured: isMetaCloudApiConfigured(),
    });
    console.log(`[${APP_NAME}] Dashboard active at ${APP_BASE_URL}`);

    void scrubLegacyPlaintextDiskSecrets().catch(() => undefined);
    void ensureBootstrapAdminUser().catch((err) => {
      logError('bootstrap_admin_failed', { error: err instanceof Error ? err.message : String(err) });
    });

    const readEmailDispatchedSlots = (): string[] => {
      const saved = getSettingSync<string[]>('email_dispatched_slots', []);
      return Array.isArray(saved) ? saved.map(String) : [];
    };
    const recordEmailDispatchedSlot = (slotId: string) => {
      const existing = readEmailDispatchedSlots();
      if (!existing.includes(slotId)) existing.push(slotId);
      setSettingFireAndForget('email_dispatched_slots', existing.slice(-30), 'email-cron');
    };

    const emailCronExpressions = EMAIL_CRON_EXPRESSION
      .split(';')
      .map((expr) => expr.trim())
      .filter((expr) => expr && cron.validate(expr));

    const acquireEmailAdvisoryLock = async (): Promise<boolean> => {
      try {
        const rows = await query<{ locked: boolean }>('SELECT pg_try_advisory_lock(78451201) AS locked');
        return rows.length === 0 || Boolean(rows[0]?.locked);
      } catch {
        return true;
      }
    };
    const releaseEmailAdvisoryLock = async (): Promise<void> => {
      await query('SELECT pg_advisory_unlock(78451201)').catch(() => undefined);
    };

    const executeScheduledEmailBriefing = async (triggerLabel: string, slotIdToMark?: string) => {
      if (!isEmailConfigured() || emailSendInProgress) {
        return;
      }
      const lockOk = await acquireEmailAdvisoryLock();
      if (!lockOk) return;
      emailSendInProgress = true;
      console.log(`[EMAIL CRON] Executing automated ${triggerLabel} executive briefing email...`);
      try {
        const telemetry = await getTelemetryData(true);
        if (!telemetry) {
          console.warn(`[EMAIL CRON] Telemetry unavailable; skipped ${triggerLabel} email.`);
          return;
        }
        const result = await sendExecutiveBriefing(telemetry);
        lastEmailSentAt = Date.now();
        if (slotIdToMark) {
          recordEmailDispatchedSlot(slotIdToMark);
        } else {
          const { dateStr, minutesOfDay } = getCurrentIstDateAndMinutes();
          const hh = String(Math.floor(minutesOfDay / 60)).padStart(2, '0');
          const mm = String(minutesOfDay % 60).padStart(2, '0');
          recordEmailDispatchedSlot(`${dateStr}@${hh}:${mm}`);
        }
        console.log(`[EMAIL CRON] ${triggerLabel} executive briefing sent to ${result.recipientCount} recipient(s).`);
      } catch (err: any) {
        console.error(`[EMAIL CRON] Failed to send ${triggerLabel} email: ${err.message}`);
      } finally {
        emailSendInProgress = false;
        await releaseEmailAdvisoryLock();
      }
    };

    if (CRON_ENABLED) {
      for (const expr of emailCronExpressions) {
        activeCronTasks.push(
          cron.schedule(
            expr,
            async () => {
              const timeLabel = new Date().toLocaleTimeString('en-IN', {
                hour: 'numeric',
                minute: '2-digit',
                timeZone: APP_TIMEZONE,
              });
              const { dateStr } = getCurrentIstDateAndMinutes();
              const slotMatch = parseCronDailySlots([expr])[0];
              const slotId = slotMatch ? `${dateStr}@${slotMatch.key}` : undefined;
              await executeScheduledEmailBriefing(timeLabel, slotId);
            },
            { timezone: APP_TIMEZONE },
          ),
        );
      }

      const emailDailySlots = parseCronDailySlots(emailCronExpressions);
      if (emailDailySlots.length > 0) {
        const t = setInterval(() => {
          if (!isEmailConfigured() || emailSendInProgress) return;
          const { dateStr, minutesOfDay } = getCurrentIstDateAndMinutes();
          const dispatched = new Set(readEmailDispatchedSlots());
          for (const slot of emailDailySlots) {
            const slotId = `${dateStr}@${slot.key}`;
            const elapsed = minutesOfDay - slot.minutesOfDay;
            if (elapsed >= 2 && elapsed <= 180 && !dispatched.has(slotId)) {
              void executeScheduledEmailBriefing(`catch-up (${slot.key} IST)`, slotId);
              break;
            }
          }
        }, 90_000);
        t.unref?.();
        activeIntervals.push(t);
      }

      if (isEmailConfigured()) {
        console.log(`[EMAIL CRON] Scheduled automated executive email briefings: ${EMAIL_SCHEDULE_LABEL} (${APP_TIMEZONE}).`);
      } else {
        console.info(`[EMAIL CRON] Automated email schedule (${EMAIL_SCHEDULE_LABEL}) is on standby until configured via Morning Briefing UI or .env.`);
      }

      // Automated Monday 09:00 AM IST Weekly Executive Board Digest (Email + WhatsApp)
      activeCronTasks.push(
        cron.schedule(
          '0 9 * * 1',
          async () => {
            const lockOk = await acquireEmailAdvisoryLock();
            if (!lockOk) return;
            console.log('[WEEKLY DIGEST CRON] Running Monday 09:00 AM IST Weekly Executive Board Digest...');
            try {
              const telemetry = await getTelemetryData(true);
              if (!telemetry) return;
              const summary = telemetry.weekly_digest || computeWeeklyExecutiveDigest(telemetry);
              if (isEmailConfigured()) {
                const wbBuf = await buildWeeklyBoardWorkbookBuffer(telemetry);
                const pdfBuf = buildExecutivePdfBuffer({
                  date: telemetry.date,
                  stations: telemetry.all_stations,
                  statesSummary: telemetry.states_summary,
                  tmSummary: telemetry.tm_summary,
                  telemetry,
                });
                await sendWeeklyExecutiveDigest(telemetry, summary, wbBuf, pdfBuf);
                console.log('[WEEKLY DIGEST CRON] Sent Weekly Executive Board Digest email.');
              }
              if (getWhatsAppStatus().connected && !isWorkerClientMode()) {
                await sendWhatsAppMessage('briefing', buildWeeklyWhatsAppDigest(summary));
                console.log('[WEEKLY DIGEST CRON] Sent Weekly Executive Board Digest WhatsApp.');
              }
            } catch (err: any) {
              console.error(`[WEEKLY DIGEST CRON] Error: ${err.message}`);
            } finally {
              await releaseEmailAdvisoryLock();
            }
          },
          { timezone: APP_TIMEZONE },
        ),
      );
    }

    const refreshLearningData = () => {
      void getTelemetryData(true).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[FORECAST FEEDBACK] Scheduled daily learning refresh failed: ${message}`);
      });
    };
    refreshLearningData();
    const learningTimer = setInterval(refreshLearningData, LEARNING_REFRESH_INTERVAL_MS);
    learningTimer.unref?.();
    activeIntervals.push(learningTimer);

    if (process.env.E2E_IPC_BRIDGE !== '1') {
      // Watch Manual Work/sale.xlsx for automatic ETL ingestion & cache invalidation
      const watchedExcelPath = path.join(PROJECT_ROOT, 'Manual Work', 'sale.xlsx');
      watchedPaths.push(watchedExcelPath);
      let lastProcessedMtime = fs.existsSync(watchedExcelPath) ? fs.statSync(watchedExcelPath).mtimeMs : 0;
      let autoLoadInProgress = false;
      fs.watchFile(watchedExcelPath, { interval: 5000 }, async (curr, prev) => {
        if (autoLoadInProgress || curr.mtimeMs === 0 || curr.mtimeMs <= prev.mtimeMs || curr.mtimeMs === lastProcessedMtime) {
          return;
        }
        lastProcessedMtime = curr.mtimeMs;
        if (!isLoaderConfigured()) {
          console.info('[AUTO-INGEST] Detected change in Manual Work/sale.xlsx, but BOT_LOADER_PASSWORD is not configured.');
          return;
        }
        autoLoadInProgress = true;
        try {
          console.log('[AUTO-INGEST] Detected updated Manual Work/sale.xlsx; starting automatic validation and load...');
          const { processSaleFile } = await import('../Manual Work/load_sales.js');
          const loaded = await processSaleFile(watchedExcelPath, false);
          if (loaded) {
            invalidateAllTelemetryCaches();
            await getTelemetryData(true);
            console.log('[AUTO-INGEST] Telemetry cache refreshed with newly ingested sales workbook.');
          }
        } catch (err: any) {
          console.error(`[AUTO-INGEST] Failed to auto-ingest sale.xlsx: ${err.message}`);
        } finally {
          autoLoadInProgress = false;
        }
      });

      // Ensure Holiday Calendar.xlsx (2026–2027+) exists on disk and watch for Excel edits
      void ensureAndLoadHolidayCalendarExcel()
        .then((summary) => {
          console.log(
            `[HOLIDAY CALENDAR] Active from ${summary.sourceFile}: ${summary.totalHolidays} dates covering ${summary.yearsCovered.join(', ')}.`,
          );
        })
        .catch((err: any) => {
          console.warn(`[HOLIDAY CALENDAR] Fallback active: ${err.message}`);
        });

      watchedPaths.push(HOLIDAY_EXCEL_PATH);
      let lastHolidayMtime = fs.existsSync(HOLIDAY_EXCEL_PATH) ? fs.statSync(HOLIDAY_EXCEL_PATH).mtimeMs : 0;
      fs.watchFile(HOLIDAY_EXCEL_PATH, { interval: 5000 }, async (curr, prev) => {
        if (curr.mtimeMs === 0 || curr.mtimeMs <= prev.mtimeMs || curr.mtimeMs === lastHolidayMtime) {
          return;
        }
        lastHolidayMtime = curr.mtimeMs;
        try {
          const summary = await ensureAndLoadHolidayCalendarExcel(HOLIDAY_EXCEL_PATH);
          clearWalkForwardCache();
          invalidateAllTelemetryCaches();
          console.log(
            `[HOLIDAY CALENDAR] Reloaded updated Holiday Calendar.xlsx (${summary.totalHolidays} holidays across ${summary.yearsCovered.join(', ')}).`,
          );
          await getTelemetryData(true);
        } catch (err: any) {
          console.error(`[HOLIDAY CALENDAR] Failed to reload Holiday Calendar.xlsx: ${err.message}`);
        }
      });

      // Watch TM Target Daily.xlsx for monthly updates & automatic target reload
      const watchedTmTargetPath = path.join(PROJECT_ROOT, 'TM Target Daily.xlsx');
      watchedPaths.push(watchedTmTargetPath);
      let lastTargetMtime = fs.existsSync(watchedTmTargetPath) ? fs.statSync(watchedTmTargetPath).mtimeMs : 0;
      fs.watchFile(watchedTmTargetPath, { interval: 5000 }, async (curr, prev) => {
        if (curr.mtimeMs === 0 || curr.mtimeMs <= prev.mtimeMs || curr.mtimeMs === lastTargetMtime) {
          return;
        }
        lastTargetMtime = curr.mtimeMs;
        try {
          invalidateTmTargetDailyCache();
          const summary = await loadTmTargetDailyFromFile(watchedTmTargetPath);
          if (summary) {
            console.log(
              `[TM TARGET DAILY] Detected monthly update in TM Target Daily.xlsx (${summary.periodLabel}): ${summary.stationCount} station targets across ${summary.tmCount} TMs (Total Daily Target: ${summary.totalNetworkDailyTarget} L/d).`,
            );
            invalidateAllTelemetryCaches();
            await getTelemetryData(true);
          }
        } catch (err: any) {
          console.error(`[TM TARGET DAILY] Failed to reload TM Target Daily.xlsx: ${err.message}`);
        }
      });
    }
  });

  let shuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo('server_shutdown_initiated', { signal });
    for (const task of activeCronTasks) {
      try { task.stop(); } catch { /* ignore */ }
    }
    for (const timer of activeIntervals) {
      clearInterval(timer);
    }
    for (const wp of watchedPaths) {
      try { fs.unwatchFile(wp); } catch { /* ignore */ }
    }
    await stopWhatsAppAutomation().catch(() => undefined);
    await flushPendingSettingsWrites().catch(() => undefined);
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => resolve(), 4000);
      t.unref?.();
      server.close(() => {
        clearTimeout(t);
        resolve();
      });
    });
    await closeDbPools().catch(() => undefined);
    process.exit(0);
  };

  process.once('SIGTERM', () => void gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('uncaughtException', (err) => {
    logError('uncaught_exception', { error: err?.stack || err?.message });
  });
  process.on('unhandledRejection', (reason: any) => {
    logError('unhandled_rejection', { error: reason?.stack || String(reason) });
  });
}

if (!isTestNoAutoStart) {
  void startServer();
}
