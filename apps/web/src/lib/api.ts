export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const AUTH_REFRESHED_EVENT = 'auth:token-refreshed';

let refreshInFlight: Promise<string | null> | null = null;

export function clearStoredSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem('token');
  localStorage.removeItem('refresh_token');
  localStorage.removeItem('token_expires_at');
  localStorage.removeItem('user');
}

export function storeSession(data: {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  user?: unknown;
}) {
  if (typeof window === 'undefined') return;
  localStorage.setItem('token', data.access_token);
  if (data.refresh_token) {
    localStorage.setItem('refresh_token', data.refresh_token);
  }
  if (typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)) {
    localStorage.setItem('token_expires_at', String(Date.now() + data.expires_in * 1000));
  }
  if (data.user !== undefined) {
    localStorage.setItem('user', JSON.stringify(data.user));
  }
}

/**
 * Renews the access token using the stored refresh token. Deduplicated across
 * concurrent callers so rotating refresh tokens cannot race each other.
 */
export async function refreshSessionToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    const refreshToken = localStorage.getItem('refresh_token');
    if (!refreshToken) return null;

    try {
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      if (res.status === 401) {
        clearStoredSession();
        return null;
      }
      if (!res.ok) {
        return null;
      }

      const data = await res.json();
      if (!data?.access_token) return null;

      storeSession(data);
      window.dispatchEvent(new CustomEvent(AUTH_REFRESHED_EVENT, { detail: { token: data.access_token } }));
      return data.access_token as string;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

async function fetchWithAuthRetry(url: string, buildOptions: (token: string | null) => RequestInit): Promise<Response> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
  let res = await fetch(url, buildOptions(token));

  if (res.status === 401 && typeof window !== 'undefined') {
    const newToken = await refreshSessionToken();
    if (newToken) {
      res = await fetch(url, buildOptions(newToken));
    }
    if (res.status === 401) {
      clearStoredSession();
      window.location.reload();
    }
  }

  return res;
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
