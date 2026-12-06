import { describe, expect, it } from 'vitest';
import { hostLook, hostVersion, launches, reports, retiredBecause, runsIn } from './hosts';
import type { Channel, NodeHost } from './types';

const host = (type: string, can: string[] = ['launch', 'rename', 'relabel', 'close', 'sleep'], reads: string[] = ['usage', 'model', 'effort']): NodeHost => ({ type, can, reads });
const channel = (over: Partial<Channel>): Channel => ({ id: 'c', type: 'herdr-pane', source: 'observed', label: null, state: 'ok', ...over });

describe('a host in words', () => {
  it('names the hosts it knows, and what each calls where an agent runs and what its web link opens', () => {
    expect(hostLook(host('herdr'))).toEqual({ name: 'herdr', instance: 'pane', web: 'Web terminal' });
    expect(hostLook(host('t3code', []))).toEqual({ name: 'T3 Code', instance: 'thread', web: 'T3 Code' });
  });

  it('keeps the id of a host it does not know, with neutral words', () => {
    expect(hostLook(host('other-host'))).toEqual({ name: 'other-host', instance: 'instance', web: 'Web' });
  });

  it('has no name for a computer whose client never connected', () => {
    expect(hostLook(null).name).toBe('');
    expect(hostVersion(null, { herdr: '0.9.3' })).toBe('');
  });

  it('gives the host its own version out of everything the client reported', () => {
    const versions = { node: '0.1.0', herdr: '0.9.3', plugin: '0.2.0' };
    expect(hostVersion(host('herdr'), versions)).toBe('herdr 0.9.3');
    expect(hostVersion(host('t3code'), versions)).toBe('T3 Code');
    expect(hostVersion(host('herdr'), null)).toBe('herdr');
  });
});

describe('whether rostr starts agents on a host', () => {
  it('follows what the host can do, and counts a computer not heard from as one that launches', () => {
    expect(launches(host('herdr'))).toBe(true);
    expect(launches(host('t3code', []))).toBe(false);
    expect(launches(null)).toBe(true);
  });
});

describe('what a host reports of an agent\'s work', () => {
  it('is what it lists, and everything on a computer not heard from', () => {
    const t3 = host('t3code', [], ['model']);
    expect([reports(t3, 'model'), reports(t3, 'usage'), reports(t3, 'effort')]).toEqual([true, false, false]);
    expect(reports(host('herdr'), 'usage')).toBe(true);
    expect(reports(host('herdr', [], []), 'model')).toBe(false);
    expect(reports(null, 'effort')).toBe(true);
  });
});

describe('where an agent runs', () => {
  it('is the label of its observed channel, whatever else reaches it', () => {
    const buzz = channel({ id: 'b', type: 'buzz', source: 'configured', label: 'Buzz #ops', state: 'attached' });
    expect(runsIn({ channels: [buzz, channel({ label: 'w3:p1 · reviewer' })] })).toBe('w3:p1 · reviewer');
    expect(runsIn({ channels: [channel({ type: 't3-thread', label: 'Fix the flaky test' })] })).toBe('Fix the flaky test');
  });

  it('is unknown without one, before its label is reported, and once it is gone', () => {
    expect(runsIn({ channels: [] })).toBeNull();
    expect(runsIn({ channels: [channel({ label: null })] })).toBeNull();
    expect(runsIn({ channels: [channel({ label: 'w3:p1 · reviewer', state: 'gone' })] })).toBeNull();
  });
});

describe('why an agent was retired', () => {
  it('says it in the words of the host it ran in', () => {
    expect(retiredBecause('closed', hostLook(host('herdr')))).toBe('its pane was closed');
    expect(retiredBecause('settled', hostLook(host('t3code')))).toBe('its thread was settled');
    expect(retiredBecause('archived', hostLook(host('t3code')))).toBe('its thread was archived');
    expect(retiredBecause('deleted', hostLook(null))).toBe('its instance was deleted');
    expect(retiredBecause('worktree_removed', hostLook(host('herdr')))).toBe('its worktree was removed');
  });

  it('shows a reason it does not know as rostr gave it', () => {
    expect(retiredBecause('merged_away', hostLook(host('herdr')))).toBe('merged_away');
    expect(retiredBecause('toString', hostLook(host('herdr')))).toBe('toString');
  });
});
