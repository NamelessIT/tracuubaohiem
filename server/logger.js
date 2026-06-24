import { config } from './config.js';
import { appendLine } from './lib/fsAtomic.js';

// Structured JSON-line logger. Every entry is one JSON object on one line so it
// is greppable and ingestible by log tooling. Writes to stdout/stderr and, if
// LOG_FILE is set, also appends to that file (best-effort, never blocks a
// request). Audit events go through the store, not here — this is operational
// logging (requests, warnings, errors).
function write(level, fields) {
  const entry = { ts: new Date().toISOString(), level, ...fields };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else console.log(line);
  if (config.logFile) appendLine(config.logFile, line).catch(() => {});
}

export const logger = {
  info: (fields) => write('info', fields),
  warn: (fields) => write('warn', fields),
  error: (fields) => write('error', fields)
};

// Logs one line per finished request: method, path, status, latency, ip, and
// the acting user if a route populated req.authSession before responding.
export function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    logger.info({
      msg: 'request',
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Math.round(ms),
      ip: req.ip,
      user: req.authSession?.user || null
    });
  });
  next();
}
