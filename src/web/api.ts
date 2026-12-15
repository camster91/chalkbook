// The one way the web app talks to the Worker. Same-origin cookies, JSON in and out.
// A 401 sends the person to /signin and a 409 needs_company to /setup; the call still throws so
// the caller stops what it was doing.
import { APP_NAME } from '../shared/brand';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly field?: string,
    readonly body?: Record<string, unknown>,
  ) {
    super(`${status} ${error}`);
    this.name = 'ApiError';
  }
}

type Navigate = (path: string) => void;
let navigate: Navigate = (path) => window.location.assign(path);

/** The app shell hands over react-router's navigate so redirects stay inside the SPA. */
export function setNavigator(fn: Navigate): void {
  navigate = fn;
}

export interface ApiInit extends Omit<RequestInit, 'body'> {
  /** Sent as JSON. */
  body?: unknown;
}

export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const { body, headers, ...rest } = init;
  const h = new Headers(headers);
  if (body !== undefined) h.set('content-type', 'application/json');
  return request<T>(path, { ...rest, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
}

/** A file sent as it is (a logo or a receipt photo), with the same sign-in and error handling as api(). */
export function upload<T>(path: string, file: Blob, contentType: string): Promise<T> {
  return request<T>(path, { method: 'PUT', headers: { 'content-type': contentType }, body: file });
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const h = new Headers(init.headers);
  h.set('accept', 'application/json');
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: h, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network');
  }
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const error = typeof data?.error === 'string' ? data.error : 'unknown';
    if (res.status === 401) navigate('/signin');
    else if (res.status === 409 && error === 'needs_company') navigate('/setup');
    throw new ApiError(res.status, error, typeof data?.field === 'string' ? data.field : undefined, data ?? undefined);
  }
  return data as T;
}

/** Checks a download (HEAD) before the browser fetches it, so an error is not saved as the file. */
export async function checkDownload(path: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'HEAD', credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'network');
  }
  if (res.ok) return;
  if (res.status === 401) navigate('/signin');
  throw new ApiError(res.status, 'unknown');
}

/** Plain words for an error, for a notice on screen. */
export function errorMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.';
  if (e.status === 0) return `Could not reach ${APP_NAME}. Check your connection and try again.`;
  if (e.status === 429) return 'Too many changes in a short time. Wait a few minutes and try again.';
  // The server's own plain sentence, when it has one (GST/HST rules, deposits).
  if (typeof e.body?.message === 'string' && e.body.message) return e.body.message;
  if (e.status === 404) return 'We could not find this. It may have been deleted.';
  return 'Something went wrong. Try again.';
}
