import { describe, expect, it } from 'vitest';
import { BLOCK_PX, clock, HOUR_PX, isBestHour, isBestStart, layoutLanes, minutesAt, minutesOfDay, phoneRows, slotAt, snap, topOf } from '@/lib/content/cal/day-layout';

describe('position: top = minutes × 56 / 60', () => {
  it('an hour is 56 px, a quarter is 14 px, and the way back is exact on the step', () => {
    expect(HOUR_PX).toBe(56);
    expect(topOf(60)).toBe(56);
    expect(topOf(15)).toBe(14);
    expect(topOf(14 * 60 + 32)).toBeCloseTo(813.87, 1);
    for (const minutes of [0, 15, 45, 600, 1425]) expect(minutesAt(topOf(minutes))).toBeCloseTo(minutes, 6);
  });
  it('the step is 15 minutes and the day ends at 23:45', () => {
    expect([snap(7), snap(8), snap(22), snap(23)]).toEqual([0, 15, 15, 30]);
    expect(snap(-30)).toBe(0);
    expect(snap(5000)).toBe(1425);
    expect(slotAt(topOf(14 * 60 + 20))).toBe(14 * 60 + 15);
    expect(clock(14 * 60 + 15)).toBe('14:15');
    expect(clock(0)).toBe('00:00');
  });
});

describe('minutes of the day in the display zone', () => {
  it('reads the wall clock of the zone, not of the device', () => {
    expect(minutesOfDay('2026-12-10T08:30:00Z', 'Europe/Riga')).toBe(10 * 60 + 30);
    expect(minutesOfDay('2026-12-10T08:30:00Z', 'UTC')).toBe(8 * 60 + 30);
    expect(minutesOfDay('nope', 'UTC')).toBe(0);
  });
  it('a day of 23 hours (29 March, Riga) keeps the clock it shows: nothing stands at 03:xx', () => {
    expect(minutesOfDay('2026-03-29T00:59:00Z', 'Europe/Riga')).toBe(2 * 60 + 59);
    expect(minutesOfDay('2026-03-29T01:00:00Z', 'Europe/Riga')).toBe(4 * 60);
  });
  it('a day of 25 hours (25 October, Riga) shows 03:xx twice: both land on the same place and share the width', () => {
    const first = minutesOfDay('2026-10-25T00:30:00Z', 'Europe/Riga'), second = minutesOfDay('2026-10-25T01:30:00Z', 'Europe/Riga');
    expect([first, second]).toEqual([3 * 60 + 30, 3 * 60 + 30]);
    const { blocks } = layoutLanes([{ key: 'a', minutes: first }, { key: 'b', minutes: second }]);
    expect(blocks.map((block) => block.lane)).toEqual([0, 1]);
  });
});

describe('lanes: windows of 60 minutes, at most three, the rest behind «+N»', () => {
  it('entries an hour apart do not share the width', () => {
    const { blocks, more } = layoutLanes([{ key: 'a', minutes: 600 }, { key: 'b', minutes: 660 }]);
    expect(blocks).toEqual([{ key: 'a', minutes: 600, lane: 0, lanes: 1, more: false }, { key: 'b', minutes: 660, lane: 0, lanes: 1, more: false }]);
    expect(more).toEqual([]);
  });
  it('overlapping windows split the width in lanes, in time order', () => {
    const { blocks } = layoutLanes([{ key: 'c', minutes: 750 }, { key: 'a', minutes: 730 }, { key: 'b', minutes: 760 }]);
    expect(blocks.map((block) => [block.key, block.lane, block.lanes])).toEqual([['a', 0, 3], ['c', 1, 3], ['b', 2, 3]]);
  });
  it('the fourth and the next ones are not drawn: one «+N» block holds them', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((key, index) => ({ key, minutes: 720 + index * 5 }));
    const { blocks, more } = layoutLanes(items);
    expect(blocks.map((block) => block.key)).toEqual(['a', 'b', 'c']);
    expect(blocks.every((block) => block.more && block.lanes === 3)).toBe(true);
    expect(more).toHaveLength(1);
    expect(more[0].keys).toEqual(['d', 'e']);
  });
  it('a lane is free again after an hour: the entry at 13:00 goes back to the first lane', () => {
    const { blocks } = layoutLanes([{ key: 'a', minutes: 720 }, { key: 'b', minutes: 740 }, { key: 'c', minutes: 790 }]);
    expect(blocks.find((block) => block.key === 'c')?.lane).toBe(0);
  });
  it('is a pure function of its input', () => {
    const items = [{ key: 'a', minutes: 720 }, { key: 'b', minutes: 725 }];
    expect(layoutLanes(items)).toEqual(layoutLanes([...items].reverse()));
    expect(BLOCK_PX).toBe(52);
  });
});

describe('the phone folds the empty hours outside 08–22', () => {
  it('an empty day: 00–08, hours 08…21, 22–24', () => {
    const rows = phoneRows(new Set());
    expect(rows[0]).toEqual({ kind: 'gap', from: 0, to: 8 });
    expect(rows.filter((row) => row.kind === 'hour')).toHaveLength(14);
    expect(rows[rows.length - 1]).toEqual({ kind: 'gap', from: 22, to: 24 });
  });
  it('an entry at 06:00 shows its own hour and the folded stretches go before and after it', () => {
    const rows = phoneRows(new Set([6]));
    expect(rows.slice(0, 3)).toEqual([{ kind: 'gap', from: 0, to: 6 }, { kind: 'hour', hour: 6 }, { kind: 'gap', from: 7, to: 8 }]);
  });
  it('an entry at 23:00 splits the evening', () => {
    const rows = phoneRows(new Set([23]));
    expect(rows.slice(-2)).toEqual([{ kind: 'gap', from: 22, to: 23 }, { kind: 'hour', hour: 23 }]);
  });
});

describe('the best time', () => {
  it('9–11 and 18–20, the windows of the publish dialog', () => {
    expect([8, 9, 10, 11, 17, 18, 19, 20].map(isBestHour)).toEqual([false, true, true, false, false, true, true, false]);
    expect([9, 10, 18].map(isBestStart)).toEqual([true, false, true]);
  });
});
