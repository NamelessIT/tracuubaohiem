import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(rootDir, 'data');

const isDevelopment = process.env.NODE_ENV === 'development';

export const config = {
  isDevelopment,
  rootDir,
  dataDir,
  distDir: path.join(rootDir, 'dist'),

  port: Number(isDevelopment ? process.env.API_PORT || 5174 : process.env.PORT || 8080),

  // Storage
  storeDriver: process.env.STORE_DRIVER || 'json',
  studentsFile: path.join(dataDir, 'students.json'),
  usersFile: path.join(dataDir, 'users.json'),
  auditFile: path.join(dataDir, 'audit.log'),
  backupDir: path.join(dataDir, 'backups'),
  maxImportRecords: Number(process.env.MAX_IMPORT_RECORDS || 10000),
  jsonBodyLimit: process.env.JSON_BODY_LIMIT || '10mb',

    // MySQL (when STORE_DRIVER=mysql)
  mysql: {
    host: process.env.MYSQL_HOST || 'localhost',
    port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'tracuu',
    connectionLimit: Number(process.env.MYSQL_POOL_SIZE || 10),
    charset: 'utf8mb4',
  },

  // Auth / session
  cookieName: 'tracuu_admin_session',
  sessionTtlMs: Number(process.env.SESSION_TTL_MINUTES || 480) * 60 * 1000,
  sessionSecret: process.env.SESSION_SECRET || (isDevelopment ? 'dev-only-change-this-session-secret' : ''),
  // First-run admin seed. In development we fall back to admin/admin123 so the
  // app is usable without a .env; production must set real values.
  seedAdmin: {
    username: process.env.ADMIN_USERNAME || (isDevelopment ? 'admin' : ''),
    password: process.env.ADMIN_PASSWORD || (isDevelopment ? 'admin123' : '')
  },

  // Logging
  logFile: process.env.LOG_FILE || '',

  // Search cache
  searchCacheTtlMs: Number(process.env.SEARCH_CACHE_TTL_MS || 60_000),
  searchCacheMaxEntries: Number(process.env.SEARCH_CACHE_MAX_ENTRIES || 5000),

  // Rate limits
  rateLimits: {
    publicPerMinute: Number(process.env.PUBLIC_RATE_LIMIT_PER_MINUTE || 600),
    searchPerMinute: Number(process.env.SEARCH_RATE_LIMIT_PER_MINUTE || 600),
    adminPerMinute: Number(process.env.ADMIN_RATE_LIMIT_PER_MINUTE || 80),
    loginPer15Minutes: Number(process.env.LOGIN_RATE_LIMIT_PER_15_MINUTES || 8),
    importPer10Minutes: Number(process.env.IMPORT_RATE_LIMIT_PER_10_MINUTES || 12)
  }
};

export const ROLES = ['admin', 'staff'];
export const DEFAULT_ROLE = 'staff';
