export const BASE = (import.meta.env.VITE_ROSTR_URL ?? '').replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, detail: string) {
    super(`${status} ${code}: ${detail}`);
  }
}

export async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    const body: { error?: string; detail?: string } = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? 'http_error', body.detail ?? res.statusText);
  }
  return res.json() as Promise<T>;
}
