import { describe, expect, it } from 'vitest';
import { applyPlanList, DEFAULT_PLAN_LIST, ideasAsText, isFiltered, listable, readPlanList, summarize, writePlanList } from '@/lib/content/plan-list';
import { parseDraft, stageIndex, stagePercent } from '@/app/(app)/content/plan/studio/studio-state';
import type { IdeaView } from '@/lib/content/d/ideas';

const idea = (o: Partial<IdeaView> & { id: string }): IdeaView => ({ title: 'T', format: 'carousel', pillar: '', rubric: null, status: 'planned', business: 'polar', date: null, time: null, hook: '', cta: '', postId: null, planRunId: null, source: 'manual', labItemId: null, reason: null, ...o }) as IdeaView;
const ie = (awareness: string) => ({ analysis: { awareness } }) as unknown as IdeaView['ie'];
const names = { brand: (b: string | null) => (b === 'polar' ? 'Polar' : b === 'homestory' ? 'HomeStory' : '') };

const rows = [
  idea({ id: 'a', title: 'Sauna rules', date: '2026-12-12', time: '10:00', business: 'polar', ie: ie('most'), pillar: 'rules' }),
  idea({ id: 'b', title: 'Curtains care', date: '2026-12-09', business: 'homestory', ie: ie('problem'), used: true }),
  idea({ id: 'c', title: 'No date idea', business: 'polar' }),
  idea({ id: 'd', title: 'Dropped', status: 'dropped' }),
  idea({ id: 'e', title: 'Threads text', source: 'threads', threads: { kind: 'q', text: '', topicTag: '', weekStart: '2026-12-07' } }),
];

describe('plan list', () => {
  // round 4: the list counts the same ideas as «Идеи недели» and the calendar — Threads texts of the plan included
  it('shows the plan ideas: no dropped; a Threads text of the plan is a plan idea', () => expect(listable(rows).map((r) => r.id)).toEqual(['a', 'b', 'c', 'e']));
  it('sorts by date with the undated last, by stage, by brand', () => {
    const base = listable(rows);
    expect(applyPlanList(base, DEFAULT_PLAN_LIST, names).map((r) => r.id)).toEqual(['b', 'a', 'c', 'e']);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, sort: 'stage' }, names).map((r) => r.id)).toEqual(['b', 'a', 'c', 'e']);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, sort: 'brand' }, names).map((r) => r.id)).toEqual(['b', 'a', 'c', 'e']);
  });
  it('filters by stage and by used, and searches every word', () => {
    const base = listable(rows);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, stage: 'ready' }, names).map((r) => r.id)).toEqual(['a']);
    // round 4: «Для кого» in three plain groups — «не знает о проблеме» and «знает проблему» are «новые»
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, stage: 'new' }, names).map((r) => r.id)).toEqual(['b']);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, used: 'done' }, names).map((r) => r.id)).toEqual(['b']);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, used: 'open' }, names).map((r) => r.id)).toEqual(['a', 'c', 'e']);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, q: 'polar rules' }, names).map((r) => r.id)).toEqual(['a']);
    expect(applyPlanList(base, { ...DEFAULT_PLAN_LIST, q: 'nothing here' }, names)).toEqual([]);
  });
  it('summarises what is shown', () => {
    expect(summarize(listable(rows))).toEqual({ total: 4, decision: 1, categories: 1, used: 1 });
  });
  it('the copied text is the visible list, in the visible order', () => {
    const shown = applyPlanList(listable(rows).filter((r) => !r.threads), { ...DEFAULT_PLAN_LIST, used: 'open' }, names);
    const text = ideasAsText(shown.map((i) => ({ title: i.title, brand: names.brand(i.business), date: i.date ?? undefined })));
    expect(text).toBe('1. Sauna rules\n   Polar · 2026-12-12\n\n2. No date idea\n   Polar');
  });
});

describe('plan list in the URL', () => {
  it('round-trips and keeps every other parameter', () => {
    const p = { q: 'sauna', sort: 'stage' as const, stage: 'ready', used: 'open' as const };
    const qs = writePlanList('view=calendar&x=1', true, p);
    expect(qs).toBe('view=calendar&x=1&pl=list&pq=sauna&ps=stage&pst=ready&pu=open');
    expect(readPlanList(new URLSearchParams(qs))).toEqual({ on: true, params: p });
    // an old link with a funnel stage opens its plain group
    expect(readPlanList(new URLSearchParams('pl=list&pst=most')).params.stage).toBe('ready');
  });
  it('drops defaults, and a reset leaves a clean address', () => {
    expect(writePlanList('pl=list&pq=a&pu=done', true, DEFAULT_PLAN_LIST)).toBe('pl=list');
    expect(writePlanList('pl=list&pq=a', false, DEFAULT_PLAN_LIST)).toBe('');
    expect(isFiltered(DEFAULT_PLAN_LIST)).toBe(false);
  });
  it('a broken link falls back to defaults', () => {
    expect(readPlanList(new URLSearchParams('pl=list&ps=zzz&pst=nope&pu=x')).params).toEqual(DEFAULT_PLAN_LIST);
  });
});

describe('plan studio state', () => {
  const now = Date.parse('2026-12-07T10:00:00Z');
  it('keeps a draft for 24 hours and ignores a broken one', () => {
    const fresh = JSON.stringify({ businesses: ['polar', 'x'], weeks: 3, trial: false, goal: 'g', networks: ['threads'], language: 'ru', at: now - 3600_000 });
    expect(parseDraft(fresh, now)).toMatchObject({ businesses: ['polar'], weeks: 3, trial: false, language: 'ru', networks: ['instagram', 'threads'] });
    expect(parseDraft(JSON.stringify({ at: now - 25 * 3600_000 }), now)).toBeNull();
    expect(parseDraft('{oops', now)).toBeNull();
    expect(parseDraft(null, now)).toBeNull();
  });
  it('stages only move forward and end at 100 when done', () => {
    expect([0, 24, 25, 89, 90].map(stageIndex)).toEqual([0, 0, 1, 1, 2]);
    expect(stagePercent(0, false)).toBe(5);
    expect(stagePercent(500, false)).toBe(95);
    expect(stagePercent(10, true)).toBe(100);
  });
});

import { parseHandoff } from '@/app/(app)/content/plan/studio/studio-state';
describe('home composer hand-off to the studio', () => {
  it('needs build=1 and a business of the person, clamps goal, defaults the language to lv', () => {
    expect(parseHandoff({ build: '1', biz: 'polar', lang: 'ru', goal: '  Fill weekdays  ' }, ['polar'])).toEqual({ business: 'polar', language: 'ru', goal: 'Fill weekdays' });
    expect(parseHandoff({ build: '1', biz: 'polar', lang: 'xx' }, ['polar', 'homestory'])).toEqual({ business: 'polar', language: null, goal: '' });
    expect(parseHandoff({ build: '1', biz: 'homestory' }, ['polar'])).toBeNull();
    expect(parseHandoff({ biz: 'polar' }, ['polar'])).toBeNull();
    expect(parseHandoff({ build: '1', biz: 'evil' }, ['polar'])).toBeNull();
    expect(parseHandoff({ build: '1', biz: 'polar', goal: 'x'.repeat(900) }, ['polar'])!.goal.length).toBe(400);
  });
});

import { stepIdeas } from '@/app/(app)/content/plan/studio/studio-state';
describe('studio «Идей» stepper and audience in the draft', () => {
  it('goes 3..16 and back to «all»', () => {
    expect(stepIdeas(null, 1)).toBe(8);
    expect(stepIdeas(null, -1)).toBeNull();
    expect(stepIdeas(3, -1)).toBeNull();
    expect(stepIdeas(16, 1)).toBe(16);
    expect(stepIdeas(8, -1)).toBe(7);
  });
  it('the draft keeps audience and a valid count only', () => {
    const now = Date.now();
    const d = parseDraft(JSON.stringify({ at: now, businesses: ['polar'], audience: 'riga families', ideaCount: 12 }), now)!;
    expect(d.audience).toBe('riga families');
    expect(d.ideaCount).toBe(12);
    expect(parseDraft(JSON.stringify({ at: now, businesses: ['polar'], ideaCount: 99 }), now)!.ideaCount).toBeNull();
  });
});

import { spreadPick, splitCount } from '@/lib/content/d/plan-count';
describe('«Идей»: spread and split', () => {
  it('picks evenly spaced items over the whole list', () => {
    const slots = Array.from({ length: 28 }, (_, i) => i);
    expect(spreadPick(slots, 4)).toEqual([3, 10, 17, 24]);
    expect(spreadPick(slots, 40)).toEqual(slots);
    expect(spreadPick(slots, 1)).toEqual([14]);
  });
  it('splits the total by free slots, never above what a business has', () => {
    expect(splitCount(4, [20, 20])).toEqual([2, 2]);
    expect(splitCount(5, [30, 10])).toEqual([4, 1]);
    expect(splitCount(10, [3, 40])).toEqual([1, 9]);
    expect(splitCount(16, [2, 3])).toEqual([2, 3]);
    expect(splitCount(4, [0, 9])).toEqual([0, 4]);
    expect(splitCount(3, [5, 5, 5]).reduce((a, b) => a + b, 0)).toBe(3);
  });
});

import { capSlots } from '@/lib/content/d/plan-count';
describe('capSlots: N over the whole plan', () => {
  const week = (from: string, n: number) => Array.from({ length: n }, (_, i) => ({ date: `2026-12-${String(Number(from) + i).padStart(2, '0')}`, time: '10:00' }));
  it('N = 4 over 4 weeks lands one idea per week, not the first days', () => {
    const slots = [...week('01', 7), ...week('08', 7), ...week('15', 7), ...week('22', 7)];
    const [picked] = capSlots([slots], 4);
    expect(picked).toHaveLength(4);
    const weeks = picked!.map((s) => Math.floor((Number(s.date.slice(8)) - 1) / 7));
    expect(weeks).toEqual([0, 1, 2, 3]);
  });
  it('N is the total across two businesses, split by their free slots', () => {
    const [a, b] = capSlots([week('01', 20), week('01', 20)], 4);
    expect(a!.length + b!.length).toBe(4);
    expect([a!.length, b!.length]).toEqual([2, 2]);
    const [c, d] = capSlots([week('01', 6), week('01', 18)], 8);
    expect([c!.length, d!.length]).toEqual([2, 6]);
  });
  it('without N every slot stays', () => expect(capSlots([week('01', 5)], undefined)[0]).toHaveLength(5));
});
