import { useEffect, useRef, useState } from 'react';
import { stopTutor } from '@/api/services/whiteboardService';
import type { BoardStore } from '@/features/whiteboards/boardStore';
import { pagePicture } from '@/features/whiteboards/pagePicture';
import { askTutor } from '@/features/whiteboards/tutorStream';
import type { TutorMessage } from '@/features/whiteboards/TutorPanel';
import type { TutorAction, TutorEvent } from '@api-types/ai';
import type { Box, Shape, WhiteboardPageView } from '@api-types/whiteboards';

/** One conversation with the tutor about an open board, for as long as it is open. */
export function useTutor(
  workspaceId: string,
  boardId: string,
  store: BoardStore,
  /** The first thing a turn draws, so the board can show it. */
  onFirstShape: (pageId: string, shape: Shape) => void,
  style: 'text' | 'visual',
  /** A page the turn added, so it can be shown before the next reload. */
  onPage: (pageId: string, after?: string) => void,
  /** A page the turn removed. */
  onDrop: (pageId: string) => void,
) {
  const [messages, setMessages] = useState<readonly TutorMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const about = useRef('');
  const running = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      if (running.current !== null) {
        running.current.abort();
        // Left in the middle: end it at the model too, not only here.
        void stopTutor(workspaceId, boardId).catch(() => undefined);
      }
    },
    [workspaceId, boardId],
  );

  const ask = async (
    action: TutorAction,
    prompt: string,
    label: string,
    page: WhiteboardPageView,
    /** A picture to talk about, or the area the tutor must draw in. */
    { picture, within = null }: { picture?: string | undefined; within?: Box | null } = {},
  ) => {
    if (running.current !== null) {
      return;
    }
    const abort = new AbortController();
    running.current = abort;
    setBusy(true);
    const answer: TutorMessage = { id: crypto.randomUUID(), role: 'assistant', text: '' };
    const history = messages
      .filter(({ text }) => text !== '')
      .slice(-8)
      .map(({ role, text }) => ({ role, text: text.slice(0, 2000) }));
    setMessages((now) => [
      ...now,
      {
        id: crypto.randomUUID(),
        role: 'user',
        text: label,
        ...(picture === undefined ? {} : { picture }),
      },
      answer,
    ]);
    const change = (next: Partial<TutorMessage>) => {
      Object.assign(answer, next);
      const copy = { ...answer };
      setMessages((now) => now.map((message) => (message.id === copy.id ? copy : message)));
    };
    let drawn = false;
    const onEvent = (event: TutorEvent) => {
      if (event.type === 'say') {
        change({ text: answer.text === '' ? event.text : `${answer.text}\n${event.text}` });
      } else if (event.type === 'shape') {
        const { pageId, shape } = event;
        store.receive({ id: shape.id, pageId, author: event.author ?? 'ai', shape });
        if (!drawn) {
          onFirstShape(pageId, shape);
        }
        drawn = true;
      } else if (event.type === 'erase') {
        store.forget(event.ids);
      } else if (event.type === 'page') {
        onPage(event.pageId, event.after);
      } else if (event.type === 'drop') {
        onDrop(event.pageId);
      } else if (event.type === 'error') {
        change({ error: event.code });
      } else {
        const first = event.firstMs === null ? null : event.firstMs / 1000;
        change({ timing: { first, cost: event.cost } });
      }
    };
    try {
      // What was just written must be on the server before the tutor looks.
      const [seen] = await Promise.all([
        picture === undefined
          ? pagePicture(page.id, page.height, page.backgroundUrl, { within })
          : { picture },
        store.flush(),
      ]);
      const body = {
        action,
        prompt,
        pageId: page.id,
        history,
        about: about.current,
        style,
        ...seen,
      };
      if (prompt !== '') {
        about.current = prompt;
      }
      await askTutor(workspaceId, boardId, body, onEvent, abort.signal);
    } catch {
      if (!abort.signal.aborted) {
        change({ error: 'unavailable' });
      }
    } finally {
      running.current = null;
      setBusy(false);
    }
  };

  const stop = () => {
    running.current?.abort();
    // The request may end at CloudFront only: this ends it at the model too.
    void stopTutor(workspaceId, boardId).catch(() => undefined);
  };

  return { messages, busy, ask, stop };
}
