import { isObj, type Obj } from './data';
import { ApiError, BASE, get } from './http';

export interface PreferenceDocument { revision: number; updated_at: string; value: Obj }
export interface PreferenceSource {
  read(): Promise<PreferenceDocument | null>;
  write(value: Obj, revision?: number): Promise<{ conflict: boolean; document: PreferenceDocument }>;
}

const PATH = '/v1/me/preferences/dispatchr';

function documentFrom(body: unknown): PreferenceDocument {
  if (!isObj(body) || typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 1
    || typeof body.updated_at !== 'string' || !isObj(body.value)) throw new Error('Invalid preference document');
  return { revision: body.revision, updated_at: body.updated_at, value: body.value };
}

export const preferenceApi: PreferenceSource = {
  async read() {
    try { return documentFrom(await get(PATH)); }
    catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  },
  async write(value, revision) {
    const json = JSON.stringify(value);
    if (new TextEncoder().encode(json).length > 65536) throw new RangeError('Preferences exceed 64 KiB');
    const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' });
    if (revision !== undefined) headers.set('If-Match', String(revision));
    const res = await fetch(`${BASE}${PATH}`, { method: 'PUT', headers, body: `{"value":${json}}`, redirect: 'error' });
    if (!res.ok && res.status !== 409) throw new ApiError(res.status, 'preferences', res.statusText);
    return { conflict: res.status === 409, document: documentFrom(await res.json()) };
  },
};
