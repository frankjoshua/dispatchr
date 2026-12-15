import { describe, expect, it, vi } from 'vitest';
import { PreferenceSync, type PreferenceCache } from './preferences';
import type { PreferenceDocument, PreferenceSource } from './preference-api';
import { useBrowserStorage } from './test-fixtures';
import { migratedValue } from './storage';

const doc = (revision: number, value: PreferenceDocument['value']) => ({ revision, value, updated_at: '2026-12-01T12:00:00Z' });
function client(remote: PreferenceDocument | null, initial: PreferenceCache = { base: null, value: {} }) {
  const source = {
    read: vi.fn<PreferenceSource['read']>().mockResolvedValue(remote),
    write: vi.fn<PreferenceSource['write']>(async (value, rev = 0) => ({ document: doc(rev + 1, value), conflict: false })),
  };
  const cache = vi.fn(), apply = vi.fn(), status = vi.fn();
  const sync = new PreferenceSync(source, initial, cache, apply, status);
  return { sync, source, cache, apply, status };
}

describe('personal settings', () => {
  const { values } = useBrowserStorage();

  it('migrates only recognized choices, filling missing fields without replacing other devices’ values', async () => {
    values.set('dispatchr.theme', 'farm');
    values.set('dispatchr.settings', '{"showService":false,"dimQuiet":true}');
    values.set('dispatchr.filter', '{"tags":["api",4],"services":["google"]}');
    values.set('dispatchr.sections', '["space"]');
    values.set('dispatchr.folded', '["left"]');
    values.set('dispatchr.visits', '{"order":["one"],"current":"one","dismissed":[]}');
    values.set('dispatchr.badges', '[{"name":"mr_*","color":"#F80"}]');
    values.set('dispatchr.artifacts.badge', '{"name":"artifacts","hide":true}');
    values.set('dispatchr.schedules.badge', '{"name":"schedules","urgency":"alarm"}');
    values.set('dispatchr.model-characters', '[{"pattern":"GPT-*","character":"astra"}]');
    values.set('dispatchr.unrelated', '{"untouched":true}');
    const remote = doc(5, { theme: 'lab', settings: { showService: true }, filter: { tags: [] }, future: [1] });
    const { sync, source, status } = client(remote, { base: null, value: migratedValue() });
    await sync.flush();
    expect(source.write).toHaveBeenCalledExactlyOnceWith({
      theme: 'lab', settings: { showService: true, dimQuiet: true }, future: [1], filter: { tags: [], services: ['google'] },
      folded: ['left'], sections: ['space'], loop: { order: ['one'], current: 'one', dismissed: [] },
      badges: [{ name: 'mr_*', color: '#ff8800' }], modelCharacters: [{ pattern: 'gpt-*', character: 'astra' }],
      artifactBadge: { name: 'artifacts', hide: true }, scheduleBadge: { name: 'schedules', urgency: 'alarm' },
    }, 5);
    expect(status).toHaveBeenLastCalledWith('synced');
  });

  it('transfers loop choices, not visit timestamps or unrecognized browser fields', () => {
    values.set('dispatchr.settings', '{"mapDetails":true,"other":true,"hideSleepers":1}');
    values.set('dispatchr.visits', '{"visits":[{"id":"two","at":2},{"id":"one","at":1}],"notes":"local"}');
    expect(migratedValue()).toEqual({
      settings: { mapDetails: true }, loop: { order: ['one', 'two'], current: 'two', dismissed: [] },
    });
  });

  it('does not create an empty document or treat a read failure as a 404', async () => {
    const { sync, source, status } = client(null);
    await sync.flush();
    expect(source.write).not.toHaveBeenCalled();
    sync.set('theme', 'lab');
    source.read.mockRejectedValueOnce(new Error('no connection'));
    await sync.flush(true);
    expect(status).toHaveBeenLastCalledWith('offline');
    expect(source.write).not.toHaveBeenCalled();
    await sync.flush();
    expect(source.write).toHaveBeenCalledExactlyOnceWith({ theme: 'lab' }, undefined);
  });

  it('keeps the server’s ordered rules on a collision and rebases an unrelated change on the returned revision', async () => {
    const { sync, source, apply, status } = client(doc(4, { badges: [], settings: { showService: false } }));
    await sync.flush();
    sync.set('badges', [{ name: 'local' }]);
    sync.set('settings', { showService: true });
    source.write.mockResolvedValueOnce({ conflict: true, document: doc(7, {
      badges: [{ name: 'remote' }], settings: { showService: false, dimQuiet: false }, extra: 'keep',
    }) });
    await sync.flush();
    expect(source.write).toHaveBeenLastCalledWith({ badges: [{ name: 'remote' }], settings: { showService: true, dimQuiet: false }, extra: 'keep' }, 7);
    expect(sync.get('badges')).toEqual([{ name: 'remote' }]);
    expect(apply).toHaveBeenLastCalledWith(['settings', 'badges']);
    expect(status).toHaveBeenLastCalledWith('conflict');
  });

  it('does not blindly repeat a conflicting create or overwrite a conflicting theme', async () => {
    const { sync, source } = client(null);
    sync.set('theme', 'lab');
    source.write.mockResolvedValueOnce({ conflict: true, document: doc(1, { theme: 'farm' }) });
    await sync.flush();
    expect(source.write).toHaveBeenCalledTimes(1);
    expect(sync.get('theme')).toBe('farm');
  });

  it('serializes rapid edits and never rolls back an edit made during a save', async () => {
    const { sync, source } = client(null);
    await sync.flush();
    const first = Promise.withResolvers<Awaited<ReturnType<PreferenceSource['write']>>>();
    source.write.mockReturnValueOnce(first.promise);
    sync.set('theme', 'lab');
    const request = sync.flush();
    sync.set('theme', 'farm');
    sync.set('sections', ['team']);
    expect(sync.flush()).toBe(request);
    first.resolve({ conflict: false, document: doc(1, { theme: 'lab' }) });
    await request;
    expect(source.write.mock.calls).toEqual([[{ theme: 'lab' }, undefined], [{ theme: 'farm', sections: ['team'] }, 1]]);
    expect(sync.revision).toBe(2);
  });

  it('keeps offline edits across reload and merges changes made elsewhere while disconnected', async () => {
    const { sync, source, cache, status } = client(doc(2, { theme: 'neon' }));
    await sync.flush();
    sync.set('theme', 'cubicles');
    source.write.mockRejectedValueOnce(new Error('offline'));
    await sync.flush();
    expect(status).toHaveBeenLastCalledWith('offline');
    const fresh = client(doc(3, { theme: 'neon', folded: ['left'] }), cache.mock.lastCall![0]);
    await fresh.sync.flush();
    expect(fresh.source.write).toHaveBeenCalledExactlyOnceWith({ theme: 'cubicles', folded: ['left'] }, 3);
  });
});
