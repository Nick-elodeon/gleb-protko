import { describe, expect, it } from 'vitest';
import { showGroupOf, STATUS_ORDER, STATUSES, statusOf, subOf } from '@/lib/content/cal/status';
import type { CalendarState } from '@/lib/content/cal/types';

const STATES: CalendarState[] = ['idea', 'draft', 'generating', 'review', 'approved', 'scheduled', 'planned', 'publishing', 'uncertain', 'published', 'partial', 'failed'];

describe('statusOf: exactly one of the eight for any state', () => {
  it('maps every state to a known status', () => {
    for (const state of STATES) expect(STATUSES, state).toContain(statusOf({ state }));
  });
  it('the order lists the same eight, failed first and ideas last', () => {
    expect([...STATUS_ORDER].sort()).toEqual([...STATUSES].sort());
    expect(STATUS_ORDER[0]).toBe('failed');
    expect(STATUS_ORDER[STATUS_ORDER.length - 1]).toBe('idea');
  });
  it('publishing and planned are «scheduled» with a sub line; partial is «failed» with a sub line', () => {
    expect(statusOf({ state: 'publishing' })).toBe('scheduled');
    expect(subOf({ state: 'publishing' })).toBe('publishing');
    expect(statusOf({ state: 'planned' })).toBe('scheduled');
    expect(statusOf({ state: 'partial' })).toBe('failed');
    expect(subOf({ state: 'partial' })).toBe('partial');
  });
  it('uncertain goes straight to the failure group, named «not confirmed», with no window and no clock', () => {
    expect(statusOf({ state: 'uncertain' })).toBe('failed');
    expect(subOf({ state: 'uncertain' })).toBe('unconfirmed');
    expect(statusOf.length).toBe(1);
  });
  it('the filter groups keep the old address values', () => {
    expect(showGroupOf('idea')).toBe('ideas');
    expect(showGroupOf('review')).toBe('materials');
    expect(showGroupOf('failed')).toBe('posts');
  });
});
