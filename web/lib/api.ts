import { getToken } from './session';

const API_URL = process.env.API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** The error response body, for endpoints that report more than a message. */
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Calls the HRIS API from the server, sending the signed-in user's token. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return apiWithToken<T>(path, await getToken(), init);
}

/** The proxy gets its cookie from NextRequest instead of the page's cookie store. */
export async function apiWithToken<T>(path: string, token: string | undefined, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    signal: AbortSignal.timeout(10000),
    ...init,
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const details = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const message = typeof details.error === 'string' ? details.error : 'Request failed with status ' + res.status;
    throw new ApiError(res.status, message, details);
  }
  return body as T;
}
