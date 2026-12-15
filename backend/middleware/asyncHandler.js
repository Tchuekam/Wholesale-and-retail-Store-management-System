/**
 * Shared Express 4 async error bridge and strict input validators.
 *
 * Express 4 does not catch rejected promises returned by `async` route
 * handlers; in Node 15+ an unhandled rejection terminates the whole process.
 * Wrapping every router guarantees any unexpected DB/runtime error reaches the
 * centralized error handler instead of crashing the Hub.
 */

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'all'];

function asyncHandler(fn) {
  if (typeof fn !== 'function' || fn.length === 4) return fn;
  return function wrappedHandler(req, res, next) {
    try {
      // Guard pagination query params across every wrapped route so negative
      // values never trigger Postgres LIMIT errors or inverted JS slices.
      if (req && req.query) {
        if (req.query.limit !== undefined) {
          const parsedLimit = Number(req.query.limit);
          if (Number.isFinite(parsedLimit) && parsedLimit < 1) {
            req.query.limit = '1';
          }
        }
        if (req.query.offset !== undefined) {
          const parsedOffset = Number(req.query.offset);
          if (Number.isFinite(parsedOffset) && parsedOffset < 0) {
            req.query.offset = '0';
          }
        }
      }
      const result = fn.call(this, req, res, next);
      if (result && typeof result.then === 'function') {
        result.catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Wrap all route handlers registered on an Express Router so async rejections
 * are always forwarded to `next(err)`. Call at the end of a route module before
 * exporting `router`.
 */
function wrapRouter(router) {
  if (!router || !Array.isArray(router.stack)) return router;
  for (const layer of router.stack) {
    if (layer.route && Array.isArray(layer.route.stack)) {
      for (const routeLayer of layer.route.stack) {
        if (typeof routeLayer.handle === 'function' && routeLayer.handle.length < 4) {
          routeLayer.handle = asyncHandler(routeLayer.handle);
        }
      }
    }
  }
  return router;
}

/** Parse a strictly positive safe integer (for numeric `:id` path/query params). */
function parsePositiveInt(value) {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  if (!/^\d+$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0 || num > 2147483647) return null;
  return num;
}

/** Validate YYYY-MM-DD calendar date strings before passing them to Postgres ::date casts. */
function isValidIsoDate(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const MAX_IMAGE_URL_LENGTH = 2 * 1024 * 1024; // 2 MB base64 cap
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Validate user-supplied image URLs (product images, avatars, store logos).
 * Permits safe raster `data:image/*` (explicitly rejecting `image/svg+xml` to
 * prevent stored XSS) and standard `http://` or `https://` URLs.
 */
function isSafeImageUrl(value) {
  if (value === null || value === undefined || value === '') return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.length > MAX_IMAGE_URL_LENGTH) return false;
  if (SAFE_DATA_IMAGE_RE.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

module.exports = {
  asyncHandler,
  wrapRouter,
  parsePositiveInt,
  isValidIsoDate,
  isSafeImageUrl,
  HTTP_METHODS,
};
