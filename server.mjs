import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import { config } from './server/config.js';
import { logger, requestLogger } from './server/logger.js';
import { clampText } from './server/lib/text.js';
import { searchCache } from './server/cache/searchCache.js';
import { createStore } from './server/store/index.js';
import {
  createSession,
  readSession,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  requireCsrf,
  requireRole,
  optionalAuth
} from './server/auth.js';

const { isDevelopment, port } = config;
const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use(
  helmet({
    contentSecurityPolicy: isDevelopment
      ? false
      : {
          directives: {
            defaultSrc: ["'self'"],
            baseUri: ["'none'"],
            connectSrc: ["'self'"],
            formAction: ["'self'"],
            frameAncestors: ["'none'"],
            imgSrc: ["'self'", 'data:'],
            objectSrc: ["'none'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'"],
            upgradeInsecureRequests: []
          }
        },
    crossOriginEmbedderPolicy: false
  })
);
app.use(express.json({ limit: config.jsonBodyLimit }));
app.use(requestLogger);

function limiter({ windowMs, max, message }) {
  return rateLimit({ windowMs, max, standardHeaders: true, legacyHeaders: false, message: { message } });
}

// Public + search limits are per-IP. On a campus many students share one NAT
// public IP (labs, dorm/campus Wi-Fi), so defaults are generous for a shared IP
// while still throttling scripted abuse. Login/import/admin stay strict.
const publicLimiter = limiter({
  windowMs: 60_000,
  max: config.rateLimits.publicPerMinute,
  message: 'Bạn thao tác quá nhanh. Vui lòng thử lại sau.'
});
const searchLimiter = limiter({
  windowMs: 60_000,
  max: config.rateLimits.searchPerMinute,
  message: 'Bạn tìm kiếm quá nhanh. Vui lòng chờ một chút rồi thử lại.'
});
const loginLimiter = limiter({
  windowMs: 15 * 60_000,
  max: config.rateLimits.loginPer15Minutes,
  message: 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau.'
});
const adminLimiter = limiter({
  windowMs: 60_000,
  max: config.rateLimits.adminPerMinute,
  message: 'Thao tác quản trị quá nhanh. Vui lòng thử lại sau.'
});
const importLimiter = limiter({
  windowMs: 10 * 60_000,
  max: config.rateLimits.importPer10Minutes,
  message: 'Import quá nhiều lần. Vui lòng thử lại sau.'
});

const store = createStore();

// Records an audit event (who/what/where) without blocking the response. The
// event is both persisted to the queryable audit log (data/audit.log, shown in
// the admin UI) AND mirrored to the structured logger (stdout / LOG_FILE) so it
// shows up alongside operational logs.
function recordAudit(req, action, details = {}) {
  const session = req.authSession;
  const entry = {
    actor: session?.user || null,
    actorId: session?.sub || null,
    role: session?.role || null,
    ip: req.ip,
    action,
    ...details
  };
  logger.info({ msg: 'audit', ...entry });
  store.appendAudit(entry).catch((error) => logger.error({ msg: 'audit-failed', action, error: error.message }));
}

async function adminConfigured() {
  return Boolean(config.sessionSecret && await store.hasUsers());
}

// Authorizes the current session to manage a category and its students: admin
// may manage any category; staff only categories they created. Throws 404 if the
// category is missing, 403 if the staff member is not the owner.
 async function ensureManageable(req, categoryId) {
  const category = await store.findCategory(categoryId);
  if (!category) {
    const error = new Error('Mục không tồn tại.');
    error.status = 404;
    throw error;
  }
  if (!store.canManage(category, req.authSession)) {
    const error = new Error('Bạn chỉ quản lý được mục do mình tạo.');
    error.status = 403;
    throw error;
  }
  return category;
}

function validateFileName(fileName) {
  if (!fileName) return;
  const lower = String(fileName).toLowerCase();
  if (lower.endsWith('.xls') && !lower.endsWith('.xlsx')) {
    const error = new Error('Chỉ hỗ trợ file .xlsx hoặc .csv. Vui lòng chuyển file .xls sang .xlsx.');
    error.status = 400;
    throw error;
  }
  if (!lower.endsWith('.xlsx') && !lower.endsWith('.csv')) {
    const error = new Error('Chỉ hỗ trợ file .xlsx hoặc .csv.');
    error.status = 400;
    throw error;
  }
}

app.get('/api/health', publicLimiter, async (_req, res) => {
  res.json({
    ok: true,
    authRequired: true,
    adminConfigured: await adminConfigured(),
    storage: `${config.storeDriver}-single-process`,
    maxImportRecords: config.maxImportRecords
  });
});

// ----------------------------------------------------------------------- auth
app.post('/api/auth/login', loginLimiter, async (req, res, next) => {
  try {
    if (!await adminConfigured()) {
      res.status(503).json({ message: 'Chưa cấu hình tài khoản quản trị hoặc SESSION_SECRET.' });
      return;
    }

    const username = clampText(req.body?.username, 120);
    const password = String(req.body?.password || '');
    const user = await store.verifyUser(username, password);

    if (!user) {
      recordAudit(req, 'auth.login.failed', { target: username, result: 'fail' });
      res.status(401).json({ message: 'Tài khoản hoặc mật khẩu không đúng.' });
      return;
    }

    const session = createSession(user);
    setSessionCookie(res, session);
    req.authSession = session;
    recordAudit(req, 'auth.login.success', { result: 'ok' });
    res.json({ authenticated: true, user: user.username, role: user.role, csrfToken: session.csrf });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout',adminLimiter, requireAuth, requireCsrf, (req, res) => {
  clearSessionCookie(res);
  recordAudit(req, 'auth.logout');
  res.json({ authenticated: false });
});

app.get('/api/auth/me',publicLimiter ,async (req, res) => {
  const session = readSession(req);
  if (!session) {
    res.json({ authenticated: false, adminConfigured: await adminConfigured() });
    return;
  }
  res.json({
    authenticated: true,
    user: session.user,
    role: session.role,
    csrfToken: session.csrf,
    adminConfigured: await adminConfigured()
  });
});

// --------------------------------------------------------- categories / stats
app.get('/api/categories',  publicLimiter, async (_req, res, next) => {
  try {
    res.json({ categories: await store.categories() });
  } catch (error) {
    next(error);
  }
});

app.get('/api/stats', publicLimiter, async (_req, res, next) => {
  try {
    res.json(await store.stats());
  } catch (error) {
    next(error);
  }
});

// Admin list of categories the current user may manage (admin = all; staff = own).
app.get('/api/admin/categories', adminLimiter, requireAuth, async (req, res, next) => {
  try {
    res.json({ categories: await store.manageableCategories(req.authSession) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/admin/categories', adminLimiter, requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const category = await store.addCategory(req.body?.name, {
      id: req.authSession.sub,
      name: req.authSession.user
    });
    recordAudit(req, 'category.create', { target: category.id, name: category.name });
    res.status(201).json({ category, total: (await store.manageableCategories(req.authSession)).length });
    } catch (error) {
    next(error);
  }
});

app.delete('/api/admin/categories/:id', adminLimiter, requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const categoryId = clampText(req.params.id, 80);
    await ensureManageable(req, categoryId);
    await store.deleteCategory(categoryId);
    recordAudit(req, 'category.delete', { target: categoryId });
    res.json({ deleted: req.params.id, total: (await store.manageableCategories(req.authSession)).length });
  } catch (error) {
    next(error);
  }
});

// Admin-only: assign/clear the owner of a category (empty ownerId => admin-only).
app.put('/api/admin/categories/:id/owner', adminLimiter, requireAuth, requireRole('admin'), requireCsrf, async (req, res, next) => {
  try {
    const categoryId = clampText(req.params.id, 80);
    const ownerId = clampText(req.body?.ownerId, 80);
    let owner = { id: '', name: '' };
    if (ownerId) {
      const user = await store.getUserById(ownerId);
      if (!user) {
        res.status(404).json({ message: 'Không tìm thấy người dùng để gán.' });
        return;
      }
      owner = { id: user.id, name: user.username };
    }
    const category = await store.setCategoryOwner(categoryId, owner);
    recordAudit(req, 'category.reassign', { target: categoryId, newOwner: owner.name || '(không có chủ)' });
    res.json({ category });
  } catch (error) {
    next(error);
  }
});

// ----------------------------------------------------------------- search
app.get('/api/categories/:id/students', searchLimiter, optionalAuth, async (req, res, next) => {
  try {
    const categoryId = clampText(req.params.id, 80);
    const query = clampText(req.query.query, 120);
    const adminList = req.query.admin === '1';

    if (adminList && !req.authSession) {
      res.status(401).json({ message: 'Vui lòng đăng nhập quản trị.' });
      return;
    }

    if (!adminList && clampText(query, 40).length < 2) {
      res.status(400).json({ message: 'Vui lòng nhập MSSV để tra cứu.' });
      return;
    }

    // Admin list keeps flexible substring search (name/lop/nganh); never cached.
    // Staff may only browse the roster of categories they own.
    if (adminList) {
      await ensureManageable(req, categoryId);
      res.json(await store.searchStudents(categoryId, { query, limit: req.query.limit, cursor: req.query.cursor }));
      return;
    }

    // Public path: exact, full MSSV only. Cache by the exact MSSV key.
    const cacheKey = `lookup:${store.getGeneration()}:${categoryId}:${clampText(query, 40).toUpperCase()}`;
    const cached = await searchCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const result = await store.lookupByMssv(categoryId, query);
    await searchCache.set(cacheKey, result);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/admin/categories/:id/import', importLimiter, requireAuth, requireCsrf, async (req, res, next) => {
  try {
    validateFileName(req.body?.fileName);
    const categoryId = clampText(req.params.id, 80);
    await ensureManageable(req, categoryId);
    const mode = req.body?.mode === 'append' ? 'append' : 'replace';
    const result = await store.importStudents(categoryId, req.body?.records, mode);
    recordAudit(req, 'student.import', { target: categoryId, mode, imported: result.imported });
    res.json(result);
  } catch (error) {
    next(error);
  }
});


app.patch('/api/admin/categories/:id/toggle-hidden', adminLimiter, requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const categoryId = clampText(req.params.id, 80);
    await ensureManageable(req, categoryId);
    const result = await store.toggleCategoryHidden(categoryId);
    recordAudit(req, 'category.toggle-hidden', { target: result.name, hidden: result.hidden });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/admin/categories/:id/students/:mssv', adminLimiter, requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const categoryId = clampText(req.params.id, 80);
    await ensureManageable(req, categoryId);
    const result = await store.upsertStudent(categoryId, req.params.mssv, req.body || {});
    recordAudit(req, 'student.upsert', { target: `${categoryId}:${result.student.mssv}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/admin/categories/:id/students/:mssv', adminLimiter, requireAuth, requireCsrf, async (req, res, next) => {
  try {
    const categoryId = clampText(req.params.id, 80);
    await ensureManageable(req, categoryId);
    const result = await store.deleteStudent(categoryId, req.params.mssv);
    recordAudit(req, 'student.delete', { target: `${categoryId}:${result.deleted}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// ------------------------------------------------- user management (admin only)
app.get('/api/admin/users', adminLimiter, requireAuth, requireRole('admin'), async (_req, res, next) => {
  try {
    res.json({ users: await store.listUsers() });
  } catch (error) {
    next(error);
  }
});

app.post('/api/admin/users', adminLimiter, requireAuth, requireRole('admin'), requireCsrf, async (req, res, next) => {
  try {
    const user = await store.createUser({
      username: req.body?.username,
      password: req.body?.password,
      role: req.body?.role,
      createdBy: req.authSession.user
    });
    recordAudit(req, 'user.create', { target: user.username, newRole: user.role });
    res.status(201).json({ user });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/admin/users/:id', adminLimiter, requireAuth, requireRole('admin'), requireCsrf, async (req, res, next) => {
  try {
    const id = clampText(req.params.id, 80);
    if (id === req.authSession.sub) {
      res.status(409).json({ message: 'Không thể xóa tài khoản đang đăng nhập.' });
      return;
    }
    const result = await store.deleteUser(id);
    recordAudit(req, 'user.delete', { target: result.deleted });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/admin/users/:id/password', adminLimiter, requireAuth, requireRole('admin'), requireCsrf, async (req, res, next) => {
  try {
    const result = await store.setUserPassword(clampText(req.params.id, 80), String(req.body?.password || ''));
    recordAudit(req, 'user.password-reset', { target: result.updated });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// ----------------------------------------------------- audit log (admin only)
app.get('/api/admin/audit', adminLimiter, requireAuth, requireRole('admin'), async (req, res, next) => {
  try {
    res.json(await store.listAudit({ limit: req.query.limit, cursor: req.query.cursor }));
  } catch (error) {
    next(error);
  }
});

// Any unmatched /api/* path returns JSON (not Express's default HTML page), so
// the client never tries to JSON.parse an HTML 404 — e.g. when the running
// server is older than the frontend and a new endpoint is missing.
app.use('/api', (req, res) => {
  res.status(404).json({ message: `Không tìm thấy API: ${req.method} ${req.path}` });
});

// --------------------------------------------------------------- static (prod)
if (!isDevelopment) {
  app.use(
    express.static(config.distDir, {
      immutable: true,
      maxAge: '1y',
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-store');
        }
      }
    })
  );
  app.get(['/', '/client', '/admin'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(`${config.distDir}/index.html`);
  });
}

app.use((error, req, res, _next) => {
  const status = Number(error.status || error.statusCode || 500);
  if (status >= 500) {
    logger.error({
      msg: 'unhandled-error',
      method: req.method,
      path: req.path,
      error: error.message,
      stack: isDevelopment ? error.stack : undefined
    });
  }
  res.status(status >= 400 && status < 600 ? status : 500).json({
    message: status >= 500 ? 'Server đang gặp lỗi. Vui lòng thử lại sau.' : error.message
  });
});

await store.init();

const server = app.listen(port, () => {
  logger.info({ msg: 'server-start', port, storage: config.storeDriver, env: isDevelopment ? 'development' : 'production' });
  if (isDevelopment && (!config.seedAdmin.username || !process.env.ADMIN_PASSWORD)) {
    logger.info({ msg: 'dev-admin-hint', note: 'Development admin login: admin / admin123' });
  }
});

process.on('unhandledRejection', (reason) => {
  logger.error({ msg: 'unhandledRejection', error: String(reason) });
});

process.on('uncaughtException', (error) => {
  logger.error({ msg: 'uncaughtException', error: error.message, stack: error.stack });
  process.exit(1);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
