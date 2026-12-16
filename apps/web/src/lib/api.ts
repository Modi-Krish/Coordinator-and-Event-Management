export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** Fired in every tab when a new access token was stored, by whichever tab. */
export const AUTH_REFRESHED_EVENT = 'auth:token-refreshed';

/** A hanging request must not block renewal: the lock below is shared by all tabs. */
const REFRESH_TIMEOUT_MS = 20_000;
/** Renew this long before the access token expires (sooner for very short-lived tokens). */
const RENEW_LEAD_SECONDS = 5 * 60;

/**
 * - `renewed`: a new access token is stored.
 * - `rejected`: the session is over, the user has to sign in again.
 * - `unavailable`: no answer (offline, API restarting). The session may well be
 *   fine, so it must be kept.
 */
export type RenewResult = 'renewed' | 'rejected' | 'unavailable';

let refreshInFlight: Promise<RenewResult> | null = null;

export function clearStoredSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('token');
  localStorage.removeItem('refresh_token');
  localStorage.removeItem('token_renew_at');
  localStorage.removeItem('token_expires_at'); // written by version 1.4.1
  localStorage.removeItem('user');
}

/** Signs out in this browser and shows the sign-in form. */
export function endSession() {
  clearStoredSession();
  window.location.reload();
}

export function storeSession(data: {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  user?: unknown;
}) {
  if (typeof window === 'undefined') return;
  if (data.refresh_token) {
    localStorage.setItem('refresh_token', data.refresh_token);
  }
  if (typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)) {
    const renewInSeconds = Math.max(data.expires_in - RENEW_LEAD_SECONDS, data.expires_in * 0.8);
    localStorage.setItem('token_renew_at', String(Date.now() + renewInSeconds * 1000));
  }
  if (data.user !== undefined) {
    localStorage.setItem('user', JSON.stringify(data.user));
  }
  // Last: other tabs react to this key, and then find everything else in place.
  localStorage.setItem('token', data.access_token);
}

/** Supabase replaces the refresh token on every use, so only one tab may use it at a time. */
async function withRefreshLock(run: () => Promise<RenewResult>): Promise<RenewResult> {
  // Web Locks exist only on https and localhost.
  return navigator.locks ? await navigator.locks.request('auth-refresh', run) : run();
}

async function renewSession(failedToken: string | null): Promise<RenewResult> {
  const refreshToken = localStorage.getItem('refresh_token');
  const currentToken = localStorage.getItem('token');
  if (!refreshToken || !currentToken) return 'rejected';
  // While we waited for the lock, another tab has renewed the session.
  if (failedToken && currentToken !== failedToken) return 'renewed';

  try {
    const res = await fetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    if (res.status === 400 || res.status === 401 || res.status === 403) return 'rejected';
    if (!res.ok) return 'unavailable';

    const data = await res.json();
    if (!data?.access_token) return 'unavailable';

    // Signed out, or signed in as somebody else, while the request was running.
    if (localStorage.getItem('refresh_token') !== refreshToken) {
      return localStorage.getItem('token') ? 'renewed' : 'rejected';
    }
    storeSession(data);
    window.dispatchEvent(new CustomEvent(AUTH_REFRESHED_EVENT));
    return 'renewed';
  } catch {
    return 'unavailable';
  }
}

/**
 * Renews the access token. Pass the token that was refused (or is about to
 * expire): if another tab has replaced it already, no request is made.
 */
export function refreshSession(failedToken: string | null): Promise<RenewResult> {
  if (typeof window === 'undefined') return Promise.resolve('unavailable');
  refreshInFlight ??= withRefreshLock(() => renewSession(failedToken)).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function fetchWithAuthRetry(url: string, buildOptions: (token: string | null) => RequestInit): Promise<Response> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  const res = await fetch(url, buildOptions(token));
  if (res.status !== 401 || typeof window === 'undefined') return res;

  const outcome = await refreshSession(token);
  if (outcome === 'unavailable') {
    throw new Error('The server cannot be reached right now. Please try again in a moment.');
  }
  if (outcome === 'renewed') {
    const retried = await fetch(url, buildOptions(localStorage.getItem('token')));
    if (retried.status !== 401) return retried;
  }
  endSession();
  throw new Error('Your session has ended. Please sign in again.');
}

export async function fetchAPI(endpoint: string, options: RequestInit = {}) {
  const res = await fetchWithAuthRetry(`${API_URL}${endpoint}`, (token) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return { ...options, headers };
  });

  if (!res.ok) {
    // Attempt to parse error JSON
    let errorMsg = `API error: ${res.status} ${res.statusText}`;
    try {
      const errorData = await res.json();
      if (errorData.message) errorMsg = Array.isArray(errorData.message) ? errorData.message.join(', ') : errorData.message;
    } catch (_e) {}
    throw new Error(errorMsg);
  }

  return res.json();
}

export function getAttachmentUrl(fileUrl?: string | null): string {
  if (!fileUrl) return '';
  if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://')) {
    return fileUrl;
  }
  const cleanPath = fileUrl.startsWith('/') ? fileUrl : `/${fileUrl}`;
  return `${API_URL}${cleanPath}`;
}

/**
 * File types the API accepts (it checks the content, not the name), so the file
 * picker does not offer files that would be refused. Keep in step with
 * ALLOWED_DECLARED_MIME in apps/api/src/storage/upload-validation.ts.
 */
export const ATTACHMENT_ACCEPT =
  'image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm';

export async function uploadIssueAttachment(issueId: string, file: File) {
  const res = await fetchWithAuthRetry(`${API_URL}/issues/${issueId}/attachments`, (token) => {
    const formData = new FormData();
    formData.append('file', file);
    const headers: Record<string, string> = {};
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return {
      method: 'POST',
      headers,
      body: formData,
    };
  });

  if (!res.ok) {
    let errorMsg = `Upload error: ${res.status} ${res.statusText}`;
    try {
      const err = await res.json();
      if (err.message) errorMsg = Array.isArray(err.message) ? err.message.join(', ') : err.message;
    } catch (_e) {}
    throw new Error(errorMsg);
  }

  return res.json();
}
