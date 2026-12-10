import crypto from 'node:crypto';
import path from 'node:path';

export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

export const SECURITY_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
});

export function generateCsrfToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function isLoopbackAddress(remoteAddress) {
  if (!remoteAddress) return false;
  const addr = String(remoteAddress).trim().toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function allowedHostsForPort(port) {
  const p = Number(port);
  if (!Number.isInteger(p) || p <= 0) return [];
  return [`127.0.0.1:${p}`, `localhost:${p}`];
}

export function timingSafeTokenEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Validate loopback Host, Origin, Sec-Fetch-Site, and CSRF/proxy headers.
 * Returns { ok: true } or { ok: false, status, error, message }.
 */
export function validateRequestSecurity(req, { port, csrfToken, requireCsrfOnMutation = true } = {}) {
  const allowedHosts = allowedHostsForPort(port);
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!host || !allowedHosts.includes(host)) {
    return {
      ok: false,
      status: 403,
      error: 'forbidden_host',
      message: 'Only loopback Host headers are allowed.',
    };
  }

  const remoteAddr = req.socket?.remoteAddress;
  if (remoteAddr && !isLoopbackAddress(remoteAddr)) {
    return {
      ok: false,
      status: 403,
      error: 'forbidden_remote',
      message: 'Only loopback connections are allowed.',
    };
  }

  const method = String(req.method || 'GET').toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';

  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return {
      ok: false,
      status: 403,
      error: 'forbidden_fetch_site',
      message: 'Cross-site requests are blocked.',
    };
  }

  if (isMutation) {
    const origin = String(req.headers.origin || '').trim().toLowerCase();
    if (origin) {
      const allowedOrigins = allowedHosts.map((h) => `http://${h}`);
      if (!allowedOrigins.includes(origin)) {
        return {
          ok: false,
          status: 403,
          error: 'forbidden_origin',
          message: 'Origin must match loopback host.',
        };
      }
    }

    if (requireCsrfOnMutation) {
      const providedToken = String(req.headers['x-agy-learn-token'] || '').trim();
      const proxyHeader = String(req.headers['x-agy-learn-proxy'] || '').trim();
      const tokenValid = timingSafeTokenEqual(providedToken, csrfToken);
      const trustedProxy = proxyHeader === '1' && (!remoteAddr || isLoopbackAddress(remoteAddr));
      if (!tokenValid && !trustedProxy) {
        return {
          ok: false,
          status: 403,
          error: 'forbidden_csrf',
          message: 'Missing or invalid CSRF token.',
        };
      }
    }

    const contentLength = Number(req.headers['content-length'] || 0);
    const hasTransferEncoding = Boolean(req.headers['transfer-encoding']);
    const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
    if ((contentLength > 0 || hasTransferEncoding) && contentType && !contentType.startsWith('application/json')) {
      return {
        ok: false,
        status: 415,
        error: 'unsupported_media_type',
        message: 'Content-Type must be application/json.',
      };
    }
  }

  return { ok: true };
}

/**
 * Read a UTF-8 JSON request body safely via Buffer.concat (immune to multi-byte chunk splits).
 */
export function readJsonBody(req, { maxBytes = DEFAULT_MAX_BODY_BYTES } = {}) {
  return new Promise((resolve) => {
    let totalBytes = 0;
    let settled = false;
    const chunks = [];

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        req.pause();
        finish({
          ok: false,
          status: 413,
          error: 'payload_too_large',
          message: `Request body exceeds ${maxBytes} bytes.`,
        });
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      if (chunks.length === 0) {
        finish({ ok: true, body: {} });
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finish({ ok: true, body: {} });
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({
            ok: false,
            status: 400,
            error: 'invalid_json_object',
            message: 'Request body must be a JSON object.',
          });
          return;
        }
        finish({ ok: true, body: parsed });
      } catch {
        finish({
          ok: false,
          status: 400,
          error: 'invalid_json',
          message: 'Malformed JSON request body.',
        });
      }
    });

    req.on('error', () => {
      finish({
        ok: false,
        status: 400,
        error: 'read_error',
        message: 'Failed to read request body.',
      });
    });
  });
}

export function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
    ...extraHeaders,
  });
  res.end(body);
}

export function sendText(res, status, contentType, text, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': buf.length,
    ...extraHeaders,
  });
  res.end(buf);
}

/**
 * Safely resolve a URL path inside a static root directory (blocks traversal).
 */
export function resolveSafeStaticPath(baseDir, relPath) {
  if (typeof relPath !== 'string' || !relPath) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const stripped = decoded.replace(/^\/+/, '');
  const resolvedBase = path.resolve(baseDir);
  const fullPath = path.resolve(resolvedBase, stripped);
  if (fullPath !== resolvedBase && !fullPath.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return fullPath;
}

/**
 * Sanitize a relative app path for /api/open-browser (prevents open redirects).
 */
export function sanitizeLocalRoutePath(input) {
  if (typeof input !== 'string' || !input.trim()) return '/';
  const raw = input.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) || raw.startsWith('//')) return '/';
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  if (normalized.includes('\r') || normalized.includes('\n')) return '/';
  return normalized;
}
