import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readView, tappedDay, type DayCell } from './calendarView.ts';

describe('readView', () => {
  it('reads the saved day, week and month, and a list as a week', () => {
    assert.deepEqual(readView({ view: 'day' }), { view: 'day', list: false, month: true });
    assert.deepEqual(readView({ view: 'month' }), { view: 'month', list: false, month: true });
    assert.deepEqual(readView({ view: 'list' }), { view: 'week', list: true, month: true });
    assert.deepEqual(readView({}), { view: 'week', list: false, month: true });
    assert.deepEqual(readView({ view: 'year', allowMonth: false }), {
      view: 'week',
      list: false,
      month: false,
    });
  });
});

describe('tappedDay', () => {
  // One week row of 40px cells, Sunday 6 Dec to Saturday 12 Dec.
  const cells: DayCell[] = Array.from({ length: 7 }, (_, index) => ({
    date: `2026-12-${String(6 + index).padStart(2, '0')}`,
    left: index * 40,
    right: (index + 1) * 40,
    top: 100,
    bottom: 160,
  }));

  it('takes the day under the finger, on any day a bar spans', () => {
    // A bar from the 7th to the 10th lives in the 7th's cell; the tap is on the 9th.
    assert.equal(tappedDay({ x: 125, y: 130 }, cells, '2026-12-07', '2026-12-07'), '2026-12-09');
    assert.equal(tappedDay({ x: 41, y: 101 }, cells, '2026-12-07', '2026-12-07'), '2026-12-07');
  });

  it('falls back to the cell the bar is in, then the event start', () => {
    // A keyboard press has no point; the "+n" popover passes no cells.
    assert.equal(tappedDay(null, cells, '2026-12-08', '2026-12-07'), '2026-12-08');
    assert.equal(tappedDay({ x: 125, y: 130 }, [], '2026-12-11', '2026-12-07'), '2026-12-11');
    assert.equal(tappedDay({ x: 500, y: 130 }, cells, null, '2026-12-07'), '2026-12-07');
  });
});
