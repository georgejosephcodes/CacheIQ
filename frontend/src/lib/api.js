// API client: attaches Clerk Bearer session token, enforces timeouts and
// AbortController cancellation, reports rate-limit headers, and handles 401s.

const DEFAULT_TIMEOUT_MS = 60_000;
const API_BASE_URL = (
  typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_API_BASE_URL ?? '') : ''
).trim().replace(/\/+$/, '');

export function resolveApiUrl(path, baseUrl = API_BASE_URL) {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!base || !String(path).startsWith('/')) return path;
  return `${base}${path}`;
}

let tokenProvider = null;
let rateLimitListener = null;
let unauthorizedListener = null;

export function setTokenProvider(fn) {
  tokenProvider = fn;
}

export function setRateLimitListener(fn) {
  rateLimitListener = fn;
}

export function setUnauthorizedListener(fn) {
  unauthorizedListener = fn;
}

export function explainStatus(status, data = {}) {
  if (status === 401) return data.error ?? 'Authentication required. Sign in again to continue.';
  if (status === 409) return data.error ?? 'This action conflicts with the current state. Refresh and try again.';
  if (status === 502 || status === 504) {
    return data.error ?? 'The API is not answering. Check that the backend is running, then try again.';
  }
  if (status === 429) {
    const secs = data.retryAfterSeconds ?? 60;
    return `Too many requests this minute. Try again in ${secs} ${secs === 1 ? 'second' : 'seconds'}.`;
  }
  if (status === 413) return 'This payload is larger than the 10 MB limit. Send a smaller file.';
  if (status === 422) {
    const fields = Object.values(data.details?.fieldErrors ?? {}).flat();
    return fields.length ? `The API refused this: ${fields.join('; ')}.` : 'The API refused this request.';
  }
  if (status === 503) {
    return `Gemini did not answer. Wait a moment, then try again.${data.detail ? ` Reason: ${data.detail}` : ''}`;
  }
  return data.detail ? `${data.error ?? 'Request failed.'} ${data.detail}` : (data.error ?? `Request failed with status ${status}.`);
}

function makeAbortError(reason) {
  const err = new Error(reason);
  err.name = 'AbortError';
  return err;
}

/**
 * Call the CacheIQ backend through the same-origin proxy.
 * Never throws for network/HTTP failures; returns a normalized result object.
 */
export async function api(path, {
  method = 'GET',
  body,
  signal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  skipAuth = false,
  skipAuthRedirect = false,
  trackRateLimit = true,
} = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      status: 0,
      aborted: false,
      timedOut: false,
      offline: true,
      data: {},
      header: () => null,
      message: 'You appear to be offline. Reconnect and try again.',
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(makeAbortError('timeout'));
  }, timeoutMs);

  const forwardAbort = () => controller.abort(signal.reason ?? makeAbortError('caller'));
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      return {
        ok: false,
        status: 0,
        aborted: true,
        timedOut: false,
        offline: false,
        data: {},
        header: () => null,
        message: '',
      };
    }
    signal.addEventListener('abort', forwardAbort, { once: true });
  }

  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (!skipAuth && tokenProvider) {
    try {
      const token = await tokenProvider();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // Proceed without token so backend responds cleanly with 401.
    }
  }

  let res;
  try {
    res = await fetch(resolveApiUrl(path), {
      method,
      credentials: 'same-origin',
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', forwardAbort);

    if (!timedOut && (signal?.aborted || err?.name === 'AbortError')) {
      return {
        ok: false,
        status: 0,
        aborted: true,
        timedOut: false,
        offline: false,
        data: {},
        header: () => null,
        message: '',
      };
    }

    return {
      ok: false,
      status: 0,
      aborted: false,
      timedOut,
      offline: false,
      data: {},
      header: () => null,
      message: timedOut
        ? `No reply after ${Math.round(timeoutMs / 1000)} seconds. Try again.`
        : 'The API is not answering. Check that the server is running, then try again.',
    };
  }

  clearTimeout(timer);
  if (signal) signal.removeEventListener('abort', forwardAbort);

  const limit = res.headers.get('X-RateLimit-Limit');
  const remaining = res.headers.get('X-RateLimit-Remaining');
  if (trackRateLimit && limit !== null && rateLimitListener) {
    rateLimitListener({ remaining: remaining ?? '0', limit });
  }

  const data = await res.json().catch(() => ({}));

  if (res.status === 401 && !skipAuthRedirect && unauthorizedListener) {
    unauthorizedListener(data.error ?? 'Authentication required. Sign in again.');
  }

  return {
    ok: res.ok,
    status: res.status,
    aborted: false,
    timedOut: false,
    offline: false,
    data,
    header: (name) => res.headers.get(name),
    message: res.ok ? '' : explainStatus(res.status, data),
  };
}
