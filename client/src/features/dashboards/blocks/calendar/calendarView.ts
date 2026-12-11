export type View = 'day' | 'week' | 'month';

/** The block's saved choice (`viz.view`): week unless day or month; `list` is a week as a list. */
export function readView(viz: Record<string, unknown>): {
  view: View;
  list: boolean;
  month: boolean;
} {
  const view = viz['view'];
  return {
    view: view === 'month' ? 'month' : view === 'day' ? 'day' : 'week',
    list: view === 'list',
    month: viz['allowMonth'] !== false,
  };
}

/** A day cell of the month grid: its date (`2026-12-11`) and where it is on the screen. */
export interface DayCell {
  date: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * The day a tap on a phone month's colour bar is on. A bar that spans days is one element in the
 * first cell of its row, so the cell under the finger says the day; inside the "+n" popover (one
 * day) or without a point, the day the tapped element is in (`inside`), else the event's first.
 */
export function tappedDay(
  point: { x: number; y: number } | null,
  cells: readonly DayCell[],
  inside: string | null,
  first: string,
): string {
  if (point !== null) {
    const cell = cells.find(
      (c) => point.x >= c.left && point.x < c.right && point.y >= c.top && point.y < c.bottom,
    );
    if (cell !== undefined) {
      return cell.date;
    }
  }
  return inside ?? first;
}
