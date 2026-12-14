import fs from 'fs';
import dotenv from 'dotenv';
import path from 'path';
import { resolveProjectRoot } from './projectRoot.js';
import productConfig from '../../../product-config.json';

const PROJECT_ROOT_ENV_PATH = path.join(resolveProjectRoot(import.meta.url), '.env');

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  const merged: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parsed = dotenv.parse(line);
    for (const [key, value] of Object.entries(parsed)) {
      if (value.trim() || !(key in merged)) {
        merged[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(merged)) {
    if (!process.env[key]?.trim() && value.trim()) {
      process.env[key] = value;
    }
  }
}

// Single source of truth: project-root .env
loadEnvFile(PROJECT_ROOT_ENV_PATH);

export const PRODUCT_CONFIG = productConfig;
export const DB_HOST = process.env.DB_HOST || productConfig.database.host;
export const DB_PORT = parseInt(process.env.DB_PORT || String(productConfig.database.port), 10);
export const DB_NAME = process.env.DB_NAME || productConfig.database.name;
export const DB_USER = process.env.DB_USER || productConfig.database.readerUser;
export const DB_PASSWORD = process.env.BOT_READER_PASSWORD || process.env.DB_PASSWORD || '';
export const DB_LOADER_USER = process.env.BOT_LOADER_USER || productConfig.database.loaderUser;
export const DB_LOADER_PASSWORD = process.env.BOT_LOADER_PASSWORD || '';
export const PORT = parseInt(process.env.PORT || String(productConfig.application.port), 10);

export const DB_CONNECT_TIMEOUT = parseInt(
  process.env.DB_CONNECT_TIMEOUT || String(productConfig.database.connectTimeoutSeconds),
  10
);
export const DB_STATEMENT_TIMEOUT_MS = parseInt(
  process.env.DB_STATEMENT_TIMEOUT_MS || String(productConfig.database.statementTimeoutMs),
  10
);
export const DB_CONNECT_TIMEOUT_CEILING_MS = parseInt(
  process.env.DB_CONNECT_TIMEOUT_CEILING_MS || String(productConfig.database.connectTimeoutCeilingMs),
  10
);
export const DB_POOL_MAX = parseInt(process.env.DB_POOL_MAX || String(productConfig.database.maxConnections), 10);
export const DB_LOADER_POOL_MAX = parseInt(
  process.env.DB_LOADER_POOL_MAX || String(productConfig.database.loaderMaxConnections),
  10
);
export const DB_IDLE_TIMEOUT_MS = parseInt(
  process.env.DB_IDLE_TIMEOUT_MS || String(productConfig.database.idleTimeoutMs),
  10
);

export const SMTP_HOST = process.env.SMTP_HOST || productConfig.email.smtpHost;
export const SMTP_PORT = parseInt(process.env.SMTP_PORT || String(productConfig.email.smtpPort), 10);
const smtpSecureOverride = process.env.SMTP_SECURE?.trim();
export const SMTP_SECURE = smtpSecureOverride
  ? smtpSecureOverride.toLowerCase() === 'true'
  : productConfig.email.smtpSecure;
export const SMTP_USER = process.env.SMTP_USER || process.env.REPORT_SENDER_EMAIL || '';
export const SMTP_PASS = process.env.SMTP_PASS || process.env.REPORT_SENDER_APP_PASSWORD || '';
export const SMTP_TO = process.env.SMTP_TO || process.env.REPORT_RECIPIENT_EMAILS || '';
export const SMTP_FROM_NAME = process.env.SMTP_FROM_NAME || productConfig.email.fromName;

export const APP_NAME = process.env.APP_NAME || productConfig.application.name;
const defaultBaseUrl = new URL(productConfig.application.baseUrl);
defaultBaseUrl.port = String(PORT);
export const APP_BASE_URL = process.env.APP_BASE_URL || defaultBaseUrl.origin;
export const APP_TIMEZONE = process.env.APP_TIMEZONE || productConfig.application.timezone;
export const APP_LOCAL_HOSTNAMES = productConfig.application.localHostnames;
export const APP_LOCAL_ADDRESS_PREFIXES = productConfig.application.localAddressPrefixes;
export const APP_TRUSTED_HOST_SUFFIXES = productConfig.application.trustedHostSuffixes;

export const APP_SECRET_KEY = process.env.APP_SECRET_KEY?.trim() || '';
export const AUTH_SESSION_TTL_HOURS = Math.max(
  1,
  parseInt(process.env.AUTH_SESSION_TTL_HOURS || '12', 10) || 12,
);
export const ADMIN_BOOTSTRAP_USERNAME = process.env.ADMIN_BOOTSTRAP_USERNAME?.trim() || 'admin';
export const ADMIN_BOOTSTRAP_PASSWORD = process.env.ADMIN_BOOTSTRAP_PASSWORD?.trim() || '';
export const TRUST_PROXY = process.env.TRUST_PROXY?.trim() || 'false';
export const DB_SSL_MODE = (
  process.env.DB_SSL_MODE?.trim().toLowerCase() ||
  (['localhost', '127.0.0.1', '::1'].includes(DB_HOST.toLowerCase()) ? 'disable' : 'prefer')
) as 'disable' | 'prefer' | 'require' | 'verify-full';
export const DB_SSL_CA_PATH = process.env.DB_SSL_CA_PATH?.trim() || '';
export const WHATSAPP_MODE = (process.env.WHATSAPP_MODE?.trim().toLowerCase() || 'combined') as
  | 'combined'
  | 'worker-client'
  | 'worker';
export const WHATSAPP_WORKER_URL = process.env.WHATSAPP_WORKER_URL?.trim() || 'http://127.0.0.1:5051';
export const WHATSAPP_WORKER_SECRET = process.env.WHATSAPP_WORKER_SECRET?.trim() || '';
export const CRON_ENABLED = (() => {
  const raw = process.env.CRON_ENABLED?.trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return WHATSAPP_MODE !== 'worker-client';
})();
export const WHATSAPP_CLOUD_PHONE_NUMBER_ID = process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID?.trim() || '';
export const WHATSAPP_CLOUD_ACCESS_TOKEN = process.env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim() || '';
export const WHATSAPP_CLOUD_VERIFY_TOKEN = process.env.WHATSAPP_CLOUD_VERIFY_TOKEN?.trim() || '';
export const WHATSAPP_CLOUD_APP_SECRET = process.env.WHATSAPP_CLOUD_APP_SECRET?.trim() || '';
export const WHATSAPP_CLOUD_API_VERSION = process.env.WHATSAPP_CLOUD_API_VERSION?.trim() || 'v21.0';

const whatsappEnabledOverride = process.env.WHATSAPP_ENABLED?.trim();
export const WHATSAPP_ENABLED = whatsappEnabledOverride
  ? whatsappEnabledOverride.toLowerCase() === 'true'
  : productConfig.whatsapp.enabled;
export const WHATSAPP_RECIPIENT_NUMBERS = process.env.WHATSAPP_RECIPIENT_NUMBERS || '';
export const WHATSAPP_DAILY_MESSAGE = process.env.WHATSAPP_DAILY_MESSAGE || productConfig.whatsapp.dailyMessage;
export const WHATSAPP_WEB_VERSION = process.env.WHATSAPP_WEB_VERSION || productConfig.whatsapp.webVersion;
export const WHATSAPP_CHROME_EXECUTABLE_PATH =
  process.env.WHATSAPP_CHROME_EXECUTABLE_PATH || productConfig.whatsapp.chromeExecutablePath;
export const WHATSAPP_API_URL = process.env.WHATSAPP_API_URL || '';
export const WHATSAPP_API_TOKEN = process.env.WHATSAPP_API_TOKEN || '';
export const WHATSAPP_AUTH_DIRECTORY =
  process.env.WHATSAPP_AUTH_DIRECTORY || productConfig.whatsapp.authDirectory;
export const WHATSAPP_WEB_VERSION_CACHE_DIRECTORY =
  process.env.WHATSAPP_WEB_VERSION_CACHE_DIRECTORY || productConfig.whatsapp.webVersionCacheDirectory;
export const WHATSAPP_CRON_EXPRESSION =
  process.env.WHATSAPP_CRON_EXPRESSION?.trim() || productConfig.whatsapp.cronExpression || '';
export const WHATSAPP_SCHEDULE_LABEL =
  process.env.WHATSAPP_SCHEDULE_LABEL?.trim() || productConfig.whatsapp.scheduleLabel || WHATSAPP_CRON_EXPRESSION || 'Not scheduled';
export const WHATSAPP_SEND_COOLDOWN_SECONDS = parseInt(
  process.env.WHATSAPP_SEND_COOLDOWN_SECONDS || String(productConfig.whatsapp.sendCooldownSeconds),
  10
);

export const EMAIL_CRON_EXPRESSION = process.env.EMAIL_CRON_EXPRESSION || productConfig.email.cronExpression;
export const EMAIL_SCHEDULE_LABEL = process.env.EMAIL_SCHEDULE_LABEL || productConfig.email.scheduleLabel;
export const EMAIL_SEND_COOLDOWN_SECONDS = parseInt(
  process.env.EMAIL_SEND_COOLDOWN_SECONDS || String(productConfig.email.sendCooldownSeconds),
  10
);
export const EMAIL_API_TIMEOUT_MS = parseInt(
  process.env.EMAIL_API_TIMEOUT_MS || String(productConfig.email.apiTimeoutMs),
  10
);
export const APP_REQUEST_BODY_LIMIT = process.env.APP_REQUEST_BODY_LIMIT || productConfig.application.requestBodyLimit;
export const TELEMETRY_CACHE_DURATION_MS = parseInt(
  process.env.TELEMETRY_CACHE_DURATION_MS || String(productConfig.telemetry.cacheDurationMs),
  10
);
export const TELEMETRY_HISTORY_WINDOW_DAYS = parseInt(
  process.env.TELEMETRY_HISTORY_WINDOW_DAYS || String(productConfig.telemetry.historyWindowDays),
  10
);
export const LEARNING_REFRESH_INTERVAL_MS = parseInt(
  process.env.LEARNING_REFRESH_INTERVAL_MS || String(productConfig.telemetry.learningRefreshIntervalMs),
  10
);

