import { describe, expect, it } from 'vitest';
import { agentByRef, refOf } from './agent-ref';

const reviewer = { id: 'id-1', name: 'reviewer' };
const first = { id: 'id-2', name: 'New thread' }, second = { id: 'id-3', name: 'New thread' };
const all = [reviewer, first, second];

describe('how a link names an agent', () => {
  it('uses the name while it is the only agent with it', () => {
    expect(refOf(reviewer, all)).toBe('reviewer');
    expect(agentByRef('reviewer', all)).toBe(reviewer);
  });

  it('uses the id once another agent shares the name, so each link still opens its own agent', () => {
    expect(refOf(first, all)).toBe('id-2');
    expect(refOf(second, all)).toBe('id-3');
    expect(agentByRef(refOf(first, all), all)).toBe(first);
    expect(agentByRef(refOf(second, all), all)).toBe(second);
  });

  it('round-trips a thread title that is another agent’s id', () => {
    const thread = { id: 'thread', name: reviewer.id };
    const agents = [reviewer, thread];
    expect(agentByRef(refOf(thread, agents), agents)).toBe(thread);
    expect(agentByRef(reviewer.id, agents)).toBe(reviewer);
  });

  it('opens nothing for a name several agents share, or one nobody has', () => {
    expect(agentByRef('New thread', all)).toBeUndefined();
    expect(agentByRef('gone', all)).toBeUndefined();
  });

  it('goes back to the name once the agent is alone with it again', () => {
    expect(refOf(first, [reviewer, first])).toBe('New thread');
    expect(agentByRef('New thread', [reviewer, first])).toBe(first);
  });
});
