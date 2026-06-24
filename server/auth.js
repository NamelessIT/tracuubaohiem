import crypto from 'node:crypto';
import { config } from './config.js';

const { sessionSecret, cookieName, sessionTtlMs, isDevelopment } = config;

function parseCookies(header = '') {
  return Object.fromEntries(
    header
      .split(';')
      .map((pair) => pair.trim())
      .filter(Boolean)
      .map((pair) => {
        const index = pair.indexOf('=');
        return index >= 0
          ? [decodeURIComponent(pair.slice(0, index)), decodeURIComponent(pair.slice(index + 1))]
          : [decodeURIComponent(pair), ''];
      })
  );
}

function sign(value) {
  return crypto.createHmac('sha256', sessionSecret).update(value).digest('base64url');
}

function makeSessionToken(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(body)}`;
}

function verifySessionToken(token) {
  if (!sessionSecret || !token || !token.includes('.')) return null;
  const [body, signature] = token.split('.');
  const expected = sign(body);
  const expectedBuffer = Buffer.from(expected);
  const actualBuffer = Buffer.from(signature || '');

  if (expectedBuffer.length !== actualBuffer.length || !crypto.timingSafeEqual(expectedBuffer, actualBuffer)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function readSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  return verifySessionToken(cookies[cookieName]);
}

// Builds the session payload for a freshly authenticated user. Role is embedded
// in the signed token so authorization checks need no store lookup per request.
export function createSession(user) {
  return {
    sub: user.id,
    user: user.username,
    role: user.role,
    csrf: crypto.randomBytes(24).toString('base64url'),
    exp: Date.now() + sessionTtlMs
  };
}

export function setSessionCookie(res, session) {
  const token = makeSessionToken(session);
  const parts = [
    `${cookieName}=${encodeURIComponent(token)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.floor(sessionTtlMs / 1000)}`
  ];
  if (!isDevelopment) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${cookieName}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${isDevelopment ? '' : '; Secure'}`);
}

export function safeEqual(left, right) {
  const leftHash = crypto.createHash('sha256').update(String(left)).digest();
  const rightHash = crypto.createHash('sha256').update(String(right)).digest();
  return crypto.timingSafeEqual(leftHash, rightHash);
}

export function requireAuth(req, res, next) {
  const session = readSession(req);
  if (!session) {
    res.status(401).json({ message: 'Vui lòng đăng nhập quản trị.' });
    return;
  }
  req.authSession = session;
  next();
}

export function requireCsrf(req, res, next) {
  const provided = req.header('x-csrf-token') || '';
  const expected = req.authSession?.csrf || '';
  if (!provided || !expected || !safeEqual(provided, expected)) {
    res.status(403).json({ message: 'Phiên bảo mật không hợp lệ. Vui lòng đăng nhập lại.' });
    return;
  }
  next();
}

// Must run after requireAuth. Allows the request only if the session role is one
// of `roles`.
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.authSession || !roles.includes(req.authSession.role)) {
      res.status(403).json({ message: 'Bạn không có quyền thực hiện thao tác này.' });
      return;
    }
    next();
  };
}

export function optionalAuth(req, _res, next) {
  req.authSession = readSession(req);
  next();
}
