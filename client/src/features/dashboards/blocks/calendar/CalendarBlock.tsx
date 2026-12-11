import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import timeGridPlugin from '@fullcalendar/timegrid';
import heLocale from '@fullcalendar/core/locales/he';
import type { DateClickArg } from '@fullcalendar/interaction';
import type {
  DateSelectArg,
  DateSpanApi,
  EventClickArg,
  EventContentArg,
  EventMountArg,
} from '@fullcalendar/core';
import { CalendarClock, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { useBlockData } from '@/api/queries/blocks';
import { Button } from '@/components/ui/button';
import { SelectField } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { dateLocale, shortDate, timeOfDay } from '@/components/items/format';
import { SourceIcon } from '@/components/items/SourceIcon';
import { sourceNameKey } from '@/components/items/sources';
import { colourVar, hatchBackground, paintOf } from '@/features/colours/palette';
import { useRowColours } from '@/features/colours/useColours';
import { SourceLink } from '@/features/items/SourceLink';
import type { NewItemPreset } from '@/features/items/create/timeBlockDraft';
import { presetFromSelection } from '@/features/items/scheduled/dragPreset';
import { useItemParam } from '@/features/items/useItemParam';
import { ConflictMark, LegModeIcon } from '@/features/travel/LegMark';
import { legMarksOf } from '@/features/travel/legView';
import { useShellUi } from '@/features/shell/shellUi';
import { cn } from '@/lib/utils';
import { useCurrentWorkspace } from '@/features/workspaces/useCurrentWorkspace';
import { useLanguage } from '@/hooks/useLanguage';
import { useNow } from '@/hooks/useNow';
import { BlockFrame } from '../../BlockFrame';
import { blockTitle } from '../../chrome';
import { useGridBreakpoint } from '../../grid/useGridBreakpoint';
import type { ItemQueryRow, QueryRow } from '@api-types/builder';
import type { BlockComponentProps } from '../../registry/types';
import { applyDisplayRules } from '../../rules/applyDisplayRules';
import { usePageVars } from '../../variables/pageVars';
import { zonedParts, zonedTime } from '../clock/ClockRing.math';
import { ringProvider } from '../clock/clockModel';
import { areasAt } from '../time/areaHit';
import { isolateLtr, splitAreas } from '../time/areas';
import { activeOnly, inactiveKey } from '../time/inactive';
import { ToneMark } from '../time/ToneMark';
import {
  expandOccurrences,
  type Occurrence,
  visibleRange,
  wallDate,
  wallString,
  withSeriesFields,
  type WeekStart,
} from '../time/occurrences';
import {
  areaTagsByDay,
  timedSpans,
  toAreaEventInput,
  toAreaPeriodEventInput,
  toEventInput,
  type AreaTag,
  type CalendarAreaProps,
  type CalendarEventProps,
  type DisplayedOccurrence,
} from './calendarEvents';
import {
  READABLE_PX,
  SLOT_MINUTES,
  SLOT_PX,
  TIME_GRID_LAYOUT,
  chipLayout,
  chipMinutes,
  stretchedEvents,
  tapReach,
  type ChipLayout,
} from './chipLayout';
import { AreaChooser } from './AreaChooser';
import { readView, tappedDay, type DayCell, type View } from './calendarView';
import { readStartHour, slotTime, startScrollTop } from './startHour';
import { useSaveCalendarViz } from './useSaveCalendarViz';

/** What a phone offers: a day's hours, the week as a list, or the month as colour bars. */
type PhoneView = 'day' | 'list' | 'month';

// The interaction plugin makes the week grid selectable (a drag across free time); events stay
// put (`editable` is off).
const PLUGINS = [dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin];
const START_HOURS = Array.from({ length: 24 }, (_, hour) => {
  const label = `${String(hour).padStart(2, '0')}:00`;
  return { value: String(hour), label: <span dir="ltr">{label}</span> };
});
const EVENT_TIME = { hour: '2-digit', minute: '2-digit', hour12: false } as const;
/** A chip outside the week grid's hours (month, lists, the all-day row): one line. */
const INLINE_CHIP: ChipLayout = { kind: 'inline', titleLines: 1 };
/** The longest span a drag makes a block of: a block lasts at most a day. */
const LONGEST_DRAG_MS = 24 * 3600_000;

/** FullCalendar's `UTC` dates hold the workspace's wall clock: `2026-11-22T13:00:00`. */
const wallOf = (date: Date): string => date.toISOString().slice(0, 19);

/** A second tap or click on the same slot within this is the same gesture (select + dateClick). */
const SAME_TAP_MS = 600;

/** Where a mouse or touch event happened, in viewport px (a touch end has no `clientX`). */
function pointOf(event: Event | null | undefined): { x: number; y: number } | null {
  if (event === null || event === undefined) {
    return null;
  }
  const touch = 'changedTouches' in event ? (event as TouchEvent).changedTouches[0] : undefined;
  const source = touch ?? (event as MouseEvent);
  return typeof source.clientX === 'number' ? { x: source.clientX, y: source.clientY } : null;
}

/** What the area chooser was opened for: the tap's point, and the create preset at its time. */
interface ChooserState {
  id: number;
  point: { x: number; y: number };
  preset: NewItemPreset;
  areas: Occurrence[];
}

/** A drag on the week grid's hours (not the all-day row), a day at most, makes a block. */
function blockSpanAllowed(span: DateSpanApi): boolean {
  return !span.allDay && span.end.getTime() - span.start.getTime() <= LONGEST_DRAG_MS;
}

/**
 * FullCalendar's view for the choice. A phone has no room for seven columns of hours: its week is
 * one day's hours (or the week as a list), and its month a grid of colour bars, a tap on a day
 * opening that day.
 */
function fcView(view: View, phone: boolean, asList: boolean): string {
  if (view === 'month') {
    return 'dayGridMonth';
  }
  if (view === 'day') {
    return 'timeGridDay';
  }
  return asList ? 'listWeek' : phone ? 'timeGridDay' : 'timeGridWeek';
}

/** The week grid or the day grid: the views with hours (areas as bands, drags make blocks). */
const isTimeGrid = (viewName: string): boolean => viewName.startsWith('timeGrid');

/** A finger's sideways move at least this long, and mostly sideways, turns the page. */
const SWIPE_PX = 56;

/** Noon of `date`'s local day, so adding days never lands on the wrong side of midnight. */
function noonOf(date: Date, timeZone: string): Date {
  const p = zonedParts(date, timeZone);
  return zonedTime(p.year, p.month, p.day, 12, 0, timeZone);
}

function shift(anchor: Date, view: View, direction: -1 | 1, timeZone: string): Date {
  const p = zonedParts(anchor, timeZone);
  if (view === 'month') {
    return zonedTime(p.year, p.month + direction, 1, 12, 0, timeZone);
  }
  const days = view === 'day' ? 1 : 7;
  return zonedTime(p.year, p.month, p.day + direction * days, 12, 0, timeZone);
}

function isTimeRow(row: QueryRow): row is ItemQueryRow {
  return 'kind' in row;
}

/**
 * The calendar block (FullCalendar, MIT plugins only). Week is the default; Week or Month is
 * saved in the block's viz options for editors. Events are placed in the workspace's time zone
 * and coloured by subject or topic and role (features/colours), with their source as a small
 * icon; travel is hatched, its label on a plate of its fill. Areas are bands in their tint behind
 * everything, labelled at the top. A click opens the item Sheet (`?item=`), on the occurrence
 * clicked (`?occurrence=`). A cancelled or disabled occurrence stays, faded and struck through with
 * no fill (`tc-off`), and its time is free: a drag or a tap there treats it as nothing.
 *
 * Editors drag across free time on the week grid (not on a phone, where it is a list) to open
 * the New sheet on a time block at that time; inside an area it starts on the area's page
 * (dragPreset.ts). "New time block" in the toolbar does the same from the keyboard, or on a phone.
 */
export default function CalendarBlock({ dashboard, block, editing }: BlockComponentProps) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const locale = dateLocale(language);
  const { settings, role } = useCurrentWorkspace();
  const canWrite = role === 'editor' || role === 'owner';
  const { openItem } = useItemParam();
  const { openNewItem } = useShellUi();
  const timeZone = settings?.timezone ?? 'UTC';
  const weekStart: WeekStart = settings?.weekStart ?? 'sun';
  const now = useNow();
  const phone = useGridBreakpoint() === 'sm';
  const { vars } = usePageVars();

  const options = readView(block.viz);
  const [view, setView] = useState<View>(options.view);
  // A phone's choice is for the visit only: the block's saved view is the wide screens'.
  const [phoneView, setPhoneView] = useState<PhoneView>(() =>
    options.view === 'month' && options.month ? 'month' : options.list ? 'list' : 'day',
  );
  const shownView: View = phone
    ? phoneView === 'month'
      ? 'month'
      : phoneView === 'list'
        ? 'week'
        : 'day'
    : view;
  const asList = phone ? phoneView === 'list' : options.list;
  const [anchor, setAnchor] = useState(() => noonOf(new Date(), timeZone));
  const range = useMemo(
    // A day's grid loads its whole week: the next day is usually already there.
    () => visibleRange(shownView === 'month' ? 'month' : 'week', anchor, timeZone, weekStart),
    [shownView, anchor, timeZone, weekStart],
  );
  const rangeVar = useMemo(
    () => ({ from: range.from.toISOString(), to: range.to.toISOString() }),
    [range],
  );
  const data = useBlockData(dashboard, block, { ...vars, range: rangeVar });
  const save = useSaveCalendarViz(dashboard, block);
  const [startHour, setStartHour] = useState(() => readStartHour(block.viz));
  const region = useRef<HTMLDivElement>(null);

  const ruled = useMemo(() => {
    const rows = (data.data?.rows ?? []).filter(isTimeRow);
    return applyDisplayRules(rows, block.rules, { now, timeZone, userId: '', vars });
  }, [data.data?.rows, block.rules, now, timeZone, vars]);
  const visible = useMemo(() => ruled.filter((entry) => !entry.hidden), [ruled]);
  // What a rule hides still takes its slot out of its series: a hidden cancelled occurrence never
  // turns back into an active, busy one.
  const hiddenRows = useMemo(
    () => ruled.filter((entry) => entry.hidden).map((entry) => entry.row),
    [ruled],
  );
  // A cancelled Google occurrence (Google's id only) is titled and coloured as its series.
  const visibleRows = useMemo(() => withSeriesFields(visible.map((entry) => entry.row)), [visible]);
  const colourOf = useRowColours(visibleRows);
  const { areas, displayed } = useMemo(() => {
    const byRow = new Map(visible.map((entry) => [entry.row.id, entry] as const));
    const split = splitAreas(
      expandOccurrences(visibleRows, range, timeZone, { hidden: hiddenRows }),
      colourOf,
    );
    return {
      areas: split.areas,
      displayed: split.items.map((occurrence): DisplayedOccurrence => {
        const entry = byRow.get(occurrence.row.id);
        return {
          occurrence,
          tone: entry?.tone,
          badges: entry?.badges ?? [],
          leg: legMarksOf(t, occurrence, now) ?? undefined,
        };
      }),
    };
  }, [visible, visibleRows, hiddenRows, range, timeZone, colourOf, t, now]);
  const viewName = fcView(shownView, phone, asList);
  // A phone's month has room for a bar per event, not a name.
  const monthBars = phone && viewName === 'dayGridMonth';
  // FullCalendar draws no background events in the month grid or a list: there an area is a
  // plain event, in the area's style, that opens its sheet.
  const areasAsEvents = !isTimeGrid(viewName);
  const events = useMemo(() => {
    // A chip shorter than a line is drawn a line tall only over free time; one that can't be
    // keeps its height, its icon only, and a hit area into the free time around it (chipLayout.ts).
    const spans = timedSpans(displayed);
    const stretched = stretchedEvents(spans);
    const reach = tapReach(spans, stretched);
    return [
      ...areas.map((occurrence) =>
        (areasAsEvents ? toAreaPeriodEventInput : toAreaEventInput)(
          occurrence,
          colourOf(occurrence.row.id),
          timeZone,
        ),
      ),
      ...displayed.map((item) =>
        toEventInput(item, timeZone, colourOf(item.occurrence.row.id), {
          stretched: stretched.has(item.occurrence.key),
          tap: reach.get(item.occurrence.key),
        }),
      ),
    ];
  }, [areas, areasAsEvents, displayed, timeZone, colourOf]);
  // The week grid names each day's areas in its header (the bands behind the events have no room).
  const areaTags = useMemo(
    () => (areasAsEvents ? new Map<string, AreaTag[]>() : areaTagsByDay(areas, colourOf, timeZone)),
    [areas, areasAsEvents, colourOf, timeZone],
  );

  const calendar = useRef<FullCalendar>(null);
  useEffect(() => {
    // After the commit: a click's effects run inside it, and FullCalendar renders a new date
    // with flushSync, which React refuses there ("flushSync was called from inside a lifecycle").
    let live = true;
    queueMicrotask(() => {
      if (live) {
        calendar.current?.getApi().changeView(viewName, wallDate(anchor, timeZone));
      }
    });
    return () => {
      live = false;
    };
  }, [viewName, anchor, timeZone]);

  // Scrolls the week grid so the start hour's row sits under the day header; measured from the
  // rendered row. Only the week grid has hours to scroll to (month and lists skip it).
  const scrollToStart = useCallback(() => {
    const box = region.current;
    if (box === null || !isTimeGrid(calendar.current?.getApi().view.type ?? '')) {
      return;
    }
    const slot = box.querySelector(`.fc-timegrid-slot-lane[data-time="${slotTime(startHour)}"]`);
    if (slot === null) {
      return;
    }
    const sticky = box.querySelector('.fc-scrollgrid-section-header');
    box.scrollTop = startScrollTop({
      hour: startHour,
      slotTop: slot.getBoundingClientRect().top,
      regionTop: box.getBoundingClientRect().top,
      scrollTop: box.scrollTop,
      stickyHeight: sticky?.getBoundingClientRect().height ?? 0,
    });
  }, [startHour]);
  const scrollSoon = useCallback(() => {
    requestAnimationFrame(scrollToStart);
  }, [scrollToStart]);
  useEffect(scrollSoon, [scrollSoon]);

  const choose = (next: string) => {
    if ((next !== 'day' && next !== 'week' && next !== 'month') || next === view) {
      return;
    }
    setView(next);
    save({ view: next });
  };
  const choosePhone = (next: string) => {
    if (next === 'day' || next === 'list' || next === 'month') {
      setPhoneView(next);
    }
  };
  /** Opens one day's hours at `date` (a wall-clock date from FullCalendar). */
  const openDay = (date: Date) => {
    const wall = wallOf(date);
    const day = zonedTime(
      Number(wall.slice(0, 4)),
      Number(wall.slice(5, 7)),
      Number(wall.slice(8, 10)),
      12,
      0,
      timeZone,
    );
    setAnchor(day);
    if (phone) {
      setPhoneView('day');
    } else {
      setView('day');
    }
  };
  const turn = (direction: -1 | 1) => {
    setAnchor((current) => shift(current, shownView, direction, timeZone));
  };
  // A swipe sideways on a phone turns the day (or month): toward the start of the line is next.
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const rtl = language === 'he';
  const swipeHandlers = phone
    ? {
        onTouchStart: (event: ReactTouchEvent) => {
          const touch = event.touches[0];
          swipe.current =
            event.touches.length === 1 && touch !== undefined
              ? { x: touch.clientX, y: touch.clientY }
              : null;
        },
        onTouchEnd: (event: ReactTouchEvent) => {
          const start = swipe.current;
          const touch = event.changedTouches[0];
          swipe.current = null;
          if (start === null || touch === undefined) {
            return;
          }
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) {
            return;
          }
          // In English a swipe to the left brings the next day in from the right; Hebrew mirrors it.
          turn(dx < 0 !== rtl ? 1 : -1);
        },
      }
    : {};
  // Everything the grid shows that takes its time, areas included: a drag inside an area takes
  // its page. A cancelled or disabled one is free time.
  const liveAreas = useMemo(() => activeOnly(areas), [areas]);
  const shown = useMemo(
    () => activeOnly([...areas, ...displayed.map((item) => item.occurrence)]),
    [areas, displayed],
  );
  const selectable = canWrite && !editing && isTimeGrid(viewName);
  const [chooser, setChooser] = useState<ChooserState | null>(null);
  const lastTap = useRef({ at: 0, start: '' });
  const closeChooser = useCallback(() => {
    // A tap on the same slot right after dismissing it is a new tap, not a duplicate.
    lastTap.current = { at: 0, start: '' };
    setChooser(null);
  }, []);

  /**
   * A click (or a tap) on free time, or a drag across it (`startWall`..`endWall`, wall clock). A
   * drag, or a tap on time no area covers, opens the New sheet as ever. A click or tap on one
   * slot that painted areas cover first asks (AreaChooser): a new to-do there, or one of the
   * areas. A mouse click arrives as a selection and as a date click, a long-press on touch the
   * same: the second one is ignored.
   */
  const openAt = (startWall: string, endWall: string, jsEvent: Event | null | undefined) => {
    const nowMs = Date.now();
    if (lastTap.current.start === startWall && nowMs - lastTap.current.at < SAME_TAP_MS) {
      return;
    }
    lastTap.current = { at: nowMs, start: startWall };
    const selection = { startWall, endWall };
    const preset = presetFromSelection(selection, shown, timeZone);
    const point = pointOf(jsEvent);
    const oneSlot =
      preset.start !== undefined &&
      preset.end !== undefined &&
      preset.end.getTime() - preset.start.getTime() <= SLOT_MINUTES * 60_000;
    const covering =
      oneSlot && preset.start !== undefined && preset.end !== undefined
        ? areasAt(liveAreas, preset.start, preset.end)
        : [];
    if (point === null || covering.length === 0) {
      setChooser(null);
      openNewItem(preset);
      return;
    }
    setChooser({ id: nowMs, point, preset, areas: covering });
  };
  const createFromSelection = (arg: DateSelectArg) => {
    arg.view.calendar.unselect();
    openAt(wallOf(arg.start), wallOf(arg.end), arg.jsEvent);
  };
  /**
   * A tap with a finger: FullCalendar selects on touch only after a long press, so a tap is a
   * date click. It does what a mouse click does. A mouse's date click is left to its selection.
   */
  const tapOnGrid = (arg: DateClickArg) => {
    // A phone's month is an index: a tap on a day opens its hours.
    if (monthBars) {
      openDay(arg.date);
      return;
    }
    const isTouch = arg.jsEvent.type.startsWith('touch');
    if (!selectable || arg.allDay || !isTouch) {
      return;
    }
    const end = new Date(arg.date.getTime() + SLOT_MINUTES * 60_000);
    openAt(wallOf(arg.date), wallOf(end), arg.jsEvent);
  };
  /**
   * A tap on a phone month's colour bar opens the day it is on, like a tap on the day: for a bar
   * across days, the day under the finger (calendarView.ts).
   */
  const openTappedDay = (arg: EventClickArg) => {
    const target = arg.jsEvent.target instanceof Element ? arg.jsEvent.target : arg.el;
    // The "+n" popover is one day's, over other days' cells: its own date says it.
    const inPopover = target.closest('.fc-popover') !== null;
    const cells: DayCell[] = inPopover
      ? []
      : Array.from(
          arg.el
            .closest('.fc-daygrid-body')
            ?.querySelectorAll<HTMLElement>('.fc-daygrid-day[data-date]') ?? [],
        ).map((cell) => {
          const box = cell.getBoundingClientRect();
          return {
            date: cell.dataset['date'] ?? '',
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
          };
        });
    const inside = target.closest<HTMLElement>('[data-date]')?.dataset['date'] ?? null;
    const first = wallOf(arg.event.start ?? anchor).slice(0, 10);
    const day = tappedDay(pointOf(arg.jsEvent), cells, inside, first);
    openDay(new Date(`${day}T12:00:00Z`));
  };
  const openArea = (occurrence: { row: { id: string }; originalStart: Date | null }) => {
    openItem(occurrence.row.id, occurrence.originalStart ?? undefined);
  };

  const title = useMemo(() => {
    const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone });
    if (shownView === 'month') {
      return month.format(anchor);
    }
    if (shownView === 'day') {
      return new Intl.DateTimeFormat(locale, {
        weekday: phone ? 'short' : 'long',
        day: 'numeric',
        month: phone ? 'short' : 'long',
        timeZone,
      }).format(anchor);
    }
    const last = new Date(range.to.getTime() - 12 * 3600_000);
    return `${shortDate(range.from, locale, timeZone)} – ${shortDate(last, locale, timeZone)}`;
  }, [shownView, phone, anchor, range, locale, timeZone]);

  /** The event's time as the workspace's wall clock (FullCalendar reads it as UTC). */
  const wallTime = (date: Date | null) => (date === null ? '' : timeOfDay(date, locale, 'UTC'));

  const renderEvent = (arg: EventContentArg) => {
    // The span being dragged across (`selectMirror`): its times, nothing else yet.
    if (arg.isMirror) {
      return (
        <div
          className="px-1 text-[11px] leading-4 font-medium text-primary-foreground tabular-nums"
          data-select-mirror=""
          dir="ltr"
        >
          {wallTime(arg.event.start)}–{wallTime(arg.event.end)}
        </div>
      );
    }
    // A phone's month: a bar in the event's colour; its name and time are in its label (describe),
    // areas' too.
    if (monthBars) {
      return <span aria-hidden="true" className="block h-1" data-month-bar="" />;
    }
    const props = arg.event.extendedProps as CalendarEventProps | CalendarAreaProps;
    if ('area' in props && arg.event.display !== 'background') {
      // A list or month row: the area's title in its tint, like any event.
      return (
        <div className="flex min-w-0 items-center gap-1 px-1 text-[11px] leading-4">
          {arg.timeText === '' || arg.event.allDay ? null : (
            <span className="shrink-0 font-medium tabular-nums">{arg.timeText}</span>
          )}
          <span dir="auto" className="min-w-0 truncate">
            {arg.event.title}
          </span>
        </div>
      );
    }
    if ('area' in props) {
      // The band behind the events: its name is in the day's header (AreaTagButton), where no
      // event covers it; here only for screen readers moving through the grid.
      const when = arg.event.allDay
        ? t('timeBlocks.calendar.allDay')
        : `${wallTime(arg.event.start)}–${wallTime(arg.event.end)}`;
      return (
        <span className="sr-only">
          {t('timeBlocks.calendar.areaLabel', { title: arg.event.title, when })}
        </span>
      );
    }
    // No time of day on the chip (the owner's ruling of 2026-11-19): its name and tooltip say it.
    // In the week grid a chip tall enough has its icon on the first line and the title on the
    // lines below, as many as fit (chipLayout.ts); a shorter one, and every month or list row, has
    // the icon and the title on one line. The icon sits at the start: on the right in Hebrew.
    // On a fill the source icon takes the fill's ink; in a list (no fill) it stays muted. Travel's
    // label sits on a plate of its own fill, never on the stripes (a list row has none).
    const list = arg.view.type.startsWith('list');
    const plate = props.role === 'travel' && !list;
    const layout =
      isTimeGrid(arg.view.type) && !arg.event.allDay && arg.event.start !== null
        ? chipLayout(
            chipMinutes(arg.event.start, arg.event.end, arg.isStart, arg.isEnd),
            props.stretched,
          )
        : INLINE_CHIP;
    // A tiny chip (shorter than a line, kept at its true height) shows its icon only, as tall as
    // the chip allows (`--tc-icon`); its title and time are in its name and tooltip.
    const tiny = layout.kind === 'tiny';
    const lead = (
      <>
        {props.dueOnly && !tiny ? (
          <CalendarClock aria-hidden="true" className="size-3 shrink-0" data-due-marker />
        ) : null}
        {props.tone === undefined || tiny ? null : <ToneMark tone={props.tone} />}
        {props.legMode === null ? (
          <SourceIcon
            source={ringProvider(props.provider)}
            className={cn(
              'shrink-0',
              tiny ? '[&>svg]:size-(--tc-icon)' : '[&>svg]:size-3',
              !list && '[&>svg]:text-current',
            )}
          />
        ) : (
          <LegModeIcon mode={props.legMode} className={tiny ? 'size-(--tc-icon)' : 'size-3'} />
        )}
      </>
    );
    const extras = (
      <>
        {props.conflict ? <ConflictMark wordsClassName="tc-leg-words" /> : null}
        {/* A badge has its own surface: the page ink, not the event's fill ink, reads on it. */}
        {props.badges.map((badge) => (
          <span
            key={badge}
            className="shrink-0 rounded-sm bg-sunken px-1 text-[10px] text-foreground"
          >
            {badge}
          </span>
        ))}
      </>
    );
    const chip = cn(
      'tc-chip max-h-full min-w-0 overflow-hidden px-1 py-px text-[11px] leading-[13px]',
      plate && 'w-fit max-w-full rounded-sm',
    );
    const fill = plate ? { backgroundColor: paintOf(props).fill } : undefined;
    if (layout.kind === 'stacked') {
      return (
        <div className={cn(chip, 'flex flex-col')} style={fill} data-chip-layout="stacked">
          <span className="flex h-3.5 shrink-0 items-center gap-1 overflow-hidden">
            {lead}
            {extras}
          </span>
          <span
            dir="auto"
            className="tc-chip-title min-w-0 overflow-hidden [overflow-wrap:anywhere]"
            style={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: layout.titleLines,
            }}
            data-chip-title=""
          >
            {arg.event.title}
          </span>
        </div>
      );
    }
    if (layout.kind === 'tiny') {
      const icon = Math.min(12, Math.max(4, layout.linePx));
      return (
        <>
          {props.tap === null ? null : (
            // The finger's target: invisible, reaching only into free time (never another event).
            <span
              aria-hidden="true"
              className="absolute inset-x-0"
              style={{ top: -props.tap.above, bottom: -props.tap.below }}
              data-chip-tap=""
            />
          )}
          <div
            className={cn(chip, 'flex items-center py-0')}
            style={
              { ...fill, height: layout.linePx, '--tc-icon': `${String(icon)}px` } as CSSProperties
            }
            data-chip-layout="tiny"
          >
            {lead}
            <span className="sr-only" data-chip-title="">
              {arg.event.title}
            </span>
          </div>
        </>
      );
    }
    return (
      <div
        className={cn(chip, 'flex items-center gap-1', !plate && '@container')}
        style={fill}
        data-chip-layout="inline"
      >
        {/* A chip narrower than 64px (56px inside its padding; a half-width lane) gives the icon's room to the title. */}
        <span className={cn('flex shrink-0 items-center gap-1', !plate && '@max-[56px]:hidden')}>
          {lead}
        </span>
        <span dir="auto" className="min-w-0 truncate" data-chip-title="">
          {arg.event.title}
        </span>
        {extras}
      </div>
    );
  };

  const describe = (arg: EventMountArg) => {
    if (arg.isMirror) {
      return;
    }
    const props = arg.event.extendedProps as CalendarEventProps | CalendarAreaProps;
    arg.el.setAttribute('data-item-id', props.rowId);
    arg.el.setAttribute('data-family', props.family);
    if (props.inactive !== null) {
      arg.el.setAttribute('data-inactive', props.inactive);
    }
    if ('area' in props) {
      // The tint alone is close to the card: a 1px edge in the Scheduled step outlines it.
      arg.el.setAttribute('data-role', 'area');
      arg.el.style.setProperty('--tc-edge', colourVar(props.family, 'scheduled'));
      if (arg.event.display !== 'background' && (props.inactive !== null || monthBars)) {
        // A month or list row struck through: its name says why. A phone month's bar shows no
        // title or time, so its name carries them (a row elsewhere is named by its text).
        const areaWhen = arg.event.allDay
          ? t('timeBlocks.calendar.allDay')
          : isolateLtr(`${wallTime(arg.event.start)}–${wallTime(arg.event.end)}`);
        const areaName = [
          t('timeBlocks.calendar.areaLabel', { title: arg.event.title, when: areaWhen }),
          ...(props.inactive === null ? [] : [t(inactiveKey(props.inactive))]),
        ].join('. ');
        arg.el.setAttribute('aria-label', areaName);
        arg.el.setAttribute('title', areaName);
      }
      return;
    }
    arg.el.setAttribute('data-role', props.role);
    const { stripe } = paintOf(props);
    if (stripe !== null) {
      arg.el.style.setProperty('--tc-hatch', hatchBackground(stripe));
    }
    // The chip shows no time: its name and its tooltip carry it, the whole span when it has one
    // (kept left to right, so it reads in order inside Hebrew).
    const when = arg.event.allDay
      ? t('timeBlocks.calendar.allDay')
      : props.dueOnly || arg.event.end === null
        ? wallTime(arg.event.start)
        : isolateLtr(`${wallTime(arg.event.start)}–${wallTime(arg.event.end)}`);
    const source = t(sourceNameKey(props.provider as never));
    const label = t(
      props.dueOnly ? 'timeBlocks.calendar.dueLabel' : 'timeBlocks.calendar.eventLabel',
      { title: arg.event.title, when, source },
    );
    if (props.legMode !== null) {
      // A leg says what is wrong with it, for anyone who can't see the red edge.
      arg.el.setAttribute('data-leg-mode', props.legMode);
      arg.el.setAttribute('data-conflict', String(props.conflict));
      arg.el.setAttribute('data-past', String(props.past));
      arg.el.setAttribute('data-anchor-moved', String(props.anchorMoved));
      arg.el.setAttribute('data-length-unset', String(props.lengthUnset));
    }
    // What the chip's marks say, in its name and tooltip too (a tiny chip shows its icon only):
    // that it was cancelled or disabled (first: its time is free), a display rule's tone and
    // badges, then what is wrong with a leg, or that its trip has no length yet (last). A due
    // date's mark is the label's own ("Due: ...").
    const flags = [
      props.inactive === null ? null : t(inactiveKey(props.inactive)),
      props.tone === undefined ? null : t(`timeBlocks.tone.${props.tone}`),
      ...props.badges,
      props.conflict ? t('travel.leg.conflict') : null,
      props.lengthUnset ? t('travel.leg.setLength') : null,
    ].filter((flag) => flag !== null);
    const name = [label, ...flags].join('. ');
    arg.el.setAttribute('aria-label', name);
    arg.el.setAttribute('title', name);
  };

  const status = data.isLoading ? 'loading' : data.isError ? 'error' : 'ready';
  const rangeText = `${shortDate(range.from, locale, timeZone)} – ${shortDate(
    new Date(range.to.getTime() - 12 * 3600_000),
    locale,
    timeZone,
  )}`;

  return (
    <BlockFrame
      title={blockTitle(block, t)}
      status={status}
      onRetry={() => {
        void data.refetch();
      }}
      actions={
        editing ? undefined : (
          <>
            {view !== 'month' && !phone && !options.list ? (
              <SelectField
                aria-label={t('timeBlocks.calendar.startsAt')}
                value={String(startHour)}
                options={START_HOURS}
                onValueChange={(next) => {
                  const hour = Number(next);
                  setStartHour(hour);
                  save({ startHour: hour });
                }}
                triggerClassName="h-7 min-h-7 w-auto gap-1 pointer-coarse:h-11 pointer-coarse:min-h-11"
              />
            ) : null}
            {canWrite ? (
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t('scheduled.calendar.newBlock')}
                title={t('scheduled.calendar.newBlock')}
                data-calendar-new-block=""
                onClick={() => {
                  openNewItem({ kind: 'block' });
                }}
              >
                <Plus aria-hidden="true" />
              </Button>
            ) : null}
            {phone ? (
              <ToggleGroup
                type="single"
                value={phoneView}
                onValueChange={choosePhone}
                aria-label={t('timeBlocks.calendar.viewLabel')}
                data-calendar-phone-views=""
              >
                <ToggleGroupItem value="day">{t('timeBlocks.calendar.day')}</ToggleGroupItem>
                <ToggleGroupItem value="list">{t('timeBlocks.calendar.list')}</ToggleGroupItem>
                {options.month ? (
                  <ToggleGroupItem value="month">{t('timeBlocks.calendar.month')}</ToggleGroupItem>
                ) : null}
              </ToggleGroup>
            ) : (
              <ToggleGroup
                type="single"
                value={view}
                onValueChange={choose}
                aria-label={t('timeBlocks.calendar.viewLabel')}
              >
                <ToggleGroupItem value="day">{t('timeBlocks.calendar.day')}</ToggleGroupItem>
                <ToggleGroupItem value="week">{t('timeBlocks.calendar.week')}</ToggleGroupItem>
                {options.month ? (
                  <ToggleGroupItem value="month">{t('timeBlocks.calendar.month')}</ToggleGroupItem>
                ) : null}
              </ToggleGroup>
            )}
          </>
        )
      }
    >
      <div className="flex h-full min-h-72 flex-col gap-2" data-calendar-view={shownView}>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('timeBlocks.calendar.previous')}
            onClick={() => {
              turn(-1);
            }}
          >
            <ChevronLeft aria-hidden="true" className="rtl:rotate-180" />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={t('timeBlocks.calendar.next')}
            onClick={() => {
              turn(1);
            }}
          >
            <ChevronRight aria-hidden="true" className="rtl:rotate-180" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setAnchor(noonOf(new Date(), timeZone));
            }}
          >
            {t('timeBlocks.calendar.today')}
          </Button>
          <p
            aria-live="polite"
            className="min-w-0 flex-1 truncate text-end text-[13px] font-medium"
            data-calendar-title
          >
            {title}
          </p>
        </div>
        {displayed.length === 0 && areas.length === 0 && data.data !== undefined ? (
          <p className="shrink-0 text-[13px] text-muted-foreground">
            {t('timeBlocks.calendar.empty', { range: rangeText })}
          </p>
        ) : null}
        <div
          ref={region}
          role="region"
          tabIndex={0}
          data-start-hour={startHour}
          aria-label={t('timeBlocks.calendar.scrollRegion')}
          className={cn(
            'todolist-calendar min-h-0 flex-1 overflow-auto focus-visible:ring-2 focus-visible:ring-ring',
            // A phone's day of hours scrolls in its own box, so it opens at the start hour (the
            // page would otherwise show midnight first).
            phone && isTimeGrid(viewName) && 'max-h-[70svh]',
          )}
          data-month-bars={monthBars ? '' : undefined}
          {...swipeHandlers}
          dir={language === 'he' ? 'rtl' : 'ltr'}
          style={
            {
              '--tc-slot': `${String(SLOT_PX)}px`,
              // A stretched chip's height: a line, less the gap under every event.
              '--tc-line': `${String(READABLE_PX - 1)}px`,
            } as CSSProperties
          }
        >
          <FullCalendar
            ref={calendar}
            plugins={PLUGINS}
            initialView={viewName}
            initialDate={wallDate(anchor, timeZone)}
            timeZone="UTC"
            now={wallString(now, timeZone)}
            nowIndicator
            headerToolbar={false}
            locales={[heLocale]}
            locale={language === 'he' ? 'he' : 'en'}
            direction={language === 'he' ? 'rtl' : 'ltr'}
            firstDay={weekStart === 'sun' ? 0 : 1}
            height="auto"
            expandRows
            allDaySlot
            allDayText={t('timeBlocks.calendar.allDay')}
            // Half-hour rows tall enough for a quarter hour's line, overlapping events side by
            // side, touching ones not (chipLayout.ts).
            {...TIME_GRID_LAYOUT}
            viewDidMount={scrollSoon}
            datesSet={scrollSoon}
            defaultTimedEventDuration="00:30:00"
            eventTimeFormat={EVENT_TIME}
            slotLabelFormat={EVENT_TIME}
            // A phone's month shows three bars a day, then "+n".
            dayMaxEvents={monthBars ? 3 : true}
            // Month's timed events as filled blocks too (not dots): every event shows its colour.
            eventDisplay="block"
            eventInteractive
            displayEventEnd={false}
            selectable={selectable}
            selectMirror
            selectAllow={blockSpanAllowed}
            select={createFromSelection}
            dateClick={tapOnGrid}
            events={events}
            eventContent={renderEvent}
            dayHeaderContent={(arg) => {
              const tags = isTimeGrid(arg.view.type)
                ? areaTags.get(arg.date.toISOString().slice(0, 10))
                : undefined;
              if (tags === undefined) {
                return arg.text;
              }
              return (
                <span className="flex min-w-0 flex-col gap-0.5" data-area-tags="">
                  <span className="truncate">{arg.text}</span>
                  {tags.map((tag) => (
                    <AreaTagButton
                      key={tag.key}
                      tag={tag}
                      onOpen={() => {
                        openItem(
                          tag.rowId,
                          tag.originalStart === null ? undefined : new Date(tag.originalStart),
                        );
                      }}
                    />
                  ))}
                </span>
              );
            }}
            eventDidMount={describe}
            eventClick={(arg) => {
              arg.jsEvent.preventDefault();
              // A phone's month is an index: a bar, like its day, opens the day.
              if (monthBars) {
                openTappedDay(arg);
                return;
              }
              // An editor's click on an area's band is a click on its time: the grid's selection
              // (or tap) asks what to do there (AreaChooser). Opening the area too would race it.
              if (selectable && arg.event.display === 'background') {
                return;
              }
              const props = arg.event.extendedProps as CalendarEventProps | CalendarAreaProps;
              // Every event's click. FullCalendar's click listener covers background events too
              // (EventClicking: '.fc-event', "on both fg and bg events"), so a click on an area's
              // band may open the area, unless FullCalendar took it as the start of a selection
              // (an editor's drag across free time: the New sheet). This branch leaves that as it
              // was; the dependable way in is the tag in the day's header (AreaTagButton).
              openItem(
                props.rowId,
                props.originalStart === null ? undefined : new Date(props.originalStart),
              );
            }}
            noEventsContent={() => null}
          />
        </div>
        <SourceCount occurrences={displayed} />
      </div>
      {chooser === null ? null : (
        <AreaChooser
          key={chooser.id}
          point={chooser.point}
          rtl={language === 'he'}
          areas={chooser.areas.map((area) => ({
            key: area.key,
            title: area.row.title,
            onOpen: () => {
              openArea(area);
            },
          }))}
          onNew={() => {
            openNewItem(chooser.preset);
          }}
          onClose={closeChooser}
        />
      )}
    </BlockFrame>
  );
}

/**
 * An area named in its day's header in the week grid: a tag in the area's tint and edge, which
 * opens its sheet. The band behind the events keeps no label of its own: events would cover it at
 * the top, and a rail beside them took their width.
 */
function AreaTagButton({ tag, onOpen }: { tag: AreaTag; onOpen: () => void }) {
  const { t } = useTranslation();
  const when =
    tag.from === null
      ? t('timeBlocks.calendar.allDay')
      : isolateLtr(tag.to === null ? tag.from : `${tag.from}–${tag.to}`);
  const name = [
    t('timeBlocks.calendar.areaLabel', { title: tag.title, when }),
    ...(tag.inactive === null ? [] : [t(inactiveKey(tag.inactive))]),
  ].join('. ');
  return (
    <button
      type="button"
      data-area-tag={tag.rowId}
      data-inactive={tag.inactive ?? undefined}
      aria-label={name}
      title={name}
      onClick={onOpen}
      className={cn(
        'block min-h-5 w-full min-w-0 cursor-pointer truncate rounded-sm border px-1 text-[11px] leading-4 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring pointer-coarse:min-h-6',
        tag.inactive !== null && 'line-through opacity-60',
      )}
      style={{
        backgroundColor: colourVar(tag.family, 'area'),
        borderColor: colourVar(tag.family, 'scheduled'),
      }}
    >
      <span dir="auto">{tag.title}</span>
    </button>
  );
}

/** A row without a source URL is a data error (blocks' source-link rule), said once, quietly. */
function SourceCount({ occurrences }: { occurrences: readonly DisplayedOccurrence[] }) {
  const missing = occurrences.find((item) => item.occurrence.row.source.url === '');
  if (missing === undefined) {
    return null;
  }
  return (
    <div className="shrink-0 text-[13px]">
      <SourceLink
        source={{
          provider: missing.occurrence.row.source.provider,
          url: missing.occurrence.row.source.url,
        }}
        title={missing.occurrence.row.title}
        variant="label"
      />
    </div>
  );
}
