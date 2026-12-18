/**
 * What is on an open board. A change shows at once and is sent in small batches; what others drew
 * (the tutor, an agent, another tab) is merged in by revision. A shape with a change still on its
 * way is never overwritten by an older copy of it from the server.
 */
import {
  SHAPES_PER_WRITE,
  type Shape,
  type ShapeAuthor,
  type WhiteboardChanges,
  type WhiteboardObjectView,
} from '@api-types/whiteboards.ts';

export interface Placed {
  id: string;
  pageId: string;
  author: ShapeAuthor;
  shape: Shape;
}

export interface Write {
  upsert: { pageId: string; shape: Shape }[];
  remove: string[];
}

/** What each id was before and after one thing the person did; null: not there. */
type Step = Map<string, { before: Placed | null; after: Placed | null }>;

export type SaveState = 'saved' | 'saving' | 'failed';

const SEND_AFTER_MS = 350;
const RETRY_AFTER_MS = 4000;
const UNDO_MAX = 200;
/** The server takes 4 MB at a time; a letter is at most 3 bytes, but nearly all of it is digits. */
const WRITE_CHARS = 2_000_000;

export class BoardStore {
  rev: number;
  saveState: SaveState = 'saved';
  readonly #send: (write: Write) => Promise<unknown>;
  #objects = new Map<string, Placed>();
  /** By page, rebuilt only for a page that changed, so the other pages don't render again. */
  #pages = new Map<string, readonly Placed[]>();
  #outbox = new Map<string, Placed | null>();
  #inFlight = new Map<string, Placed | null>();
  #sending: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #undo: Step[] = [];
  #redo: Step[] = [];
  #listeners = new Set<() => void>();
  version = 0;

  constructor(
    start: { rev: number; objects: readonly WhiteboardObjectView[] },
    send: (write: Write) => Promise<unknown>,
  ) {
    this.rev = start.rev;
    this.#send = send;
    for (const { id, pageId, author, shape } of start.objects) {
      if (shape !== null) {
        this.#objects.set(id, { id, pageId, author, shape });
      }
    }
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly snapshot = (): number => this.version;

  #changed(pageIds: Iterable<string>): void {
    for (const pageId of pageIds) {
      this.#pages.delete(pageId);
    }
    this.version += 1;
    for (const listener of this.#listeners) {
      listener();
    }
  }

  /** In drawing order. The same array until something on the page changes. */
  on(pageId: string): readonly Placed[] {
    let placed = this.#pages.get(pageId);
    if (placed === undefined) {
      placed = [...this.#objects.values()].filter((object) => object.pageId === pageId);
      this.#pages.set(pageId, placed);
    }
    return placed;
  }

  get(id: string): Placed | undefined {
    return this.#objects.get(id);
  }

  get canUndo(): boolean {
    return this.#undo.length > 0;
  }

  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  #put(id: string, object: Placed | null): void {
    if (object === null) {
      this.#objects.delete(id);
    } else {
      this.#objects.set(id, object);
    }
  }

  /** One thing the person did: shown now, sent soon, undone as one. */
  apply(change: { upsert?: Omit<Placed, 'author'>[]; remove?: readonly string[] }): void {
    const step: Step = new Map();
    for (const object of change.upsert ?? []) {
      const before = this.#objects.get(object.id) ?? null;
      step.set(object.id, { before, after: { ...object, author: 'user' } });
    }
    for (const id of change.remove ?? []) {
      const before = this.#objects.get(id);
      if (before !== undefined) {
        step.set(id, { before, after: null });
      }
    }
    if (step.size === 0) {
      return;
    }
    this.#undo = [...this.#undo, step].slice(-UNDO_MAX);
    this.#redo = [];
    this.#play(step, 'after');
  }

  undo(): void {
    const step = this.#undo.pop();
    if (step === undefined) {
      return;
    }
    this.#redo.push(step);
    this.#play(step, 'before');
  }

  redo(): void {
    const step = this.#redo.pop();
    if (step === undefined) {
      return;
    }
    this.#undo.push(step);
    this.#play(step, 'after');
  }

  #play(step: Step, side: 'before' | 'after'): void {
    const pages = new Set<string>();
    for (const [id, sides] of step) {
      const object = sides[side];
      this.#put(id, object);
      this.#outbox.set(id, object);
      for (const placed of [sides.before, sides.after]) {
        if (placed !== null) {
          pages.add(placed.pageId);
        }
      }
    }
    this.saveState = 'saving';
    this.#changed(pages);
    this.#sendAfter(SEND_AFTER_MS);
  }

  /** Drawn by the tutor just now; the server has it already or is about to. */
  receive(object: Placed): void {
    this.#put(object.id, object);
    this.#changed([object.pageId]);
  }

  /** A page the tutor removed. Its ink is already gone on the server. */
  dropPage(pageId: string): void {
    const ids = [...this.#objects.values()].flatMap((object) =>
      object.pageId === pageId ? [object.id] : [],
    );
    this.forget(ids);
  }

  forget(ids: readonly string[]): void {
    const pages = ids.flatMap((id) => this.#objects.get(id)?.pageId ?? []);
    for (const id of ids) {
      this.#objects.delete(id);
    }
    if (pages.length > 0) {
      this.#changed(pages);
    }
  }

  merge(changes: WhiteboardChanges): void {
    const pages = new Set<string>();
    for (const { id, pageId, author, shape } of changes.objects) {
      if (this.#outbox.has(id) || this.#inFlight.has(id)) {
        continue;
      }
      const now = this.#objects.get(id);
      const same =
        now?.pageId === pageId &&
        now.author === author &&
        JSON.stringify(now.shape) === JSON.stringify(shape);
      if (shape === null ? now === undefined : same) {
        continue;
      }
      if (now !== undefined) {
        pages.add(now.pageId);
      }
      this.#put(id, shape === null ? null : { id, pageId, author, shape });
      pages.add(pageId);
    }
    this.rev = Math.max(this.rev, changes.rev);
    if (pages.size > 0) {
      this.#changed(pages);
    }
  }

  #sendAfter(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.flush();
    }, ms);
  }

  /** Sends what is waiting; done when the server has all of it, or a send failed. */
  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    while (this.#sending !== null) {
      await this.#sending;
    }
    if (this.#outbox.size === 0) {
      return;
    }
    this.#sending = this.#sendAll().finally(() => {
      this.#sending = null;
    });
    await this.#sending;
  }

  #nextWrite(): Map<string, Placed | null> {
    const write = new Map<string, Placed | null>();
    let size = 0;
    for (const [id, object] of this.#outbox) {
      size += JSON.stringify(object).length;
      if (write.size === SHAPES_PER_WRITE || (write.size > 0 && size > WRITE_CHARS)) {
        break;
      }
      write.set(id, object);
    }
    return write;
  }

  async #sendAll(): Promise<void> {
    while (this.#outbox.size > 0) {
      this.#inFlight = this.#nextWrite();
      for (const id of this.#inFlight.keys()) {
        this.#outbox.delete(id);
      }
      const upsert = [...this.#inFlight.values()].flatMap((object) =>
        object === null ? [] : [{ pageId: object.pageId, shape: object.shape }],
      );
      const remove = [...this.#inFlight].flatMap(([id, object]) => (object === null ? [id] : []));
      try {
        await this.#send({ upsert, remove });
        this.#inFlight = new Map();
      } catch {
        // Back in the queue, under anything done to the same shape since.
        this.#outbox = new Map([...this.#inFlight, ...this.#outbox]);
        this.#inFlight = new Map();
        this.saveState = 'failed';
        this.#changed([]);
        this.#sendAfter(RETRY_AFTER_MS);
        return;
      }
    }
    this.saveState = 'saved';
    this.#changed([]);
  }
}
