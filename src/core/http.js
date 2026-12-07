import crypto from 'node:crypto';
import { ZodError } from 'zod';
import { HttpError } from './utils.js';
import { friendlyValidation } from './friendly.js';
import { logger } from './logger.js';
import { config } from './config.js';
import { recordServerError } from '../services/errorLog.js';

export function requestId(req, res, next) {
  req.id = req.headers['x-request-id'] || crypto.randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
}

export function accessLog(req, res, next) {
  if (req.originalUrl.startsWith('/health/warm')) return next(); // pinged every few minutes: not worth a log line each
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    logger.info('http', {
      id: req.id, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode,
      ms: Number((process.hrtime.bigint() - start) / 1000000n), user: req.user?._id && String(req.user._id), tenant: req.tenantId && String(req.tenantId),
    });
  });
  next();
}


/**
 * A last line of defence behind every schema: whatever a form sends, no single text is longer than 20,000 characters, no number is absurdly large, no list
 * has more than 20,000 entries and nothing is nested deeper than 12 levels. The schemas set the real limits per field (a name is 100 characters, a phone
 * number 15 digits); this only makes sure an oversized or crafted request is turned away with a plain message instead of reaching the database.
 */
const MAX_TEXT = 20000; const MAX_LIST = 20000; const MAX_NUMBER = 1e12; const MAX_DEPTH = 12;
function tooBig(v, depth = 0) {
  if (depth > MAX_DEPTH) return 'The request is nested too deeply';
  if (typeof v === 'string') return v.length > MAX_TEXT ? 'One of the texts is far too long' : null;
  if (typeof v === 'number') return !Number.isFinite(v) || Math.abs(v) > MAX_NUMBER ? 'One of the numbers is too large' : null;
  if (Array.isArray(v)) { if (v.length > MAX_LIST) return 'One of the lists has too many entries'; for (const x of v) { const m = tooBig(x, depth + 1); if (m) return m; } return null; }
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) { if (k.length > 200) return 'The request has an oversized field name'; const m = tooBig(v[k], depth + 1); if (m) return m; } }
  return null;
}
export function bodyLimits(req, res, next) {
  const m = req.body && typeof req.body === 'object' ? tooBig(req.body) : null;
  if (m) return res.status(400).json({ error: `${m}. Shorten it and try again.`, code: 'VALIDATION', details: [] });
  next();
}

export function notFoundHandler(_req, res) {
  res.status(404).json({ error: 'Route not found', code: 'NOT_FOUND' });
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json(friendlyValidation(err));
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
  if (err?.code === 11000) return res.status(409).json({ error: 'A record with the same unique value already exists', code: 'DUPLICATE', details: { fields: Object.keys(err.keyPattern || err.keyValue || {}).filter((k) => k !== 'tenantId') } });
  if (err?.name === 'CastError') return res.status(400).json({ error: 'Invalid identifier', code: 'BAD_REQUEST' });
  if (err?.name === 'MulterError') return res.status(400).json({ error: err.message, code: 'UPLOAD' });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON', code: 'BAD_REQUEST' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large', code: 'TOO_LARGE' });
  logger.error('unhandled', { id: req.id, path: req.originalUrl, error: err?.message, stack: config.isProd ? undefined : err?.stack });
  recordServerError(req, err);
  res.status(500).json({ error: 'Internal server error', code: 'INTERNAL', requestId: req.id });
}

/** Ends a request that has not answered in time with a clear message, instead of leaving the browser waiting. */
export const requestTimeout = (ms) => (req, res, next) => {
  const t = setTimeout(() => { if (!res.headersSent) res.status(503).json({ error: 'The server took too long to answer. Please try again.', code: 'TIMEOUT', requestId: req.id }); }, ms);
  t.unref();
  const done = () => clearTimeout(t);
  res.on('finish', done); res.on('close', done);
  next();
};

/** /api/v1/... is the same API as /api/...: callers that want a stable address can pin to v1. */
export function apiVersionAlias(req, res, next) {
  if (req.url.startsWith('/api/v1/')) { req.url = `/api/${req.url.slice('/api/v1/'.length)}`; res.setHeader('x-api-version', '1'); }
  next();
}
