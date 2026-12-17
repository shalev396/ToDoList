/**
 * Asks the tutor and hands over each thing it says or draws the moment it arrives
 * (server/src/services/tutorStream.ts: newline-delimited JSON).
 */
import { baseURL } from '@/api/instance';
import { getAiKey } from '@/api/services/whiteboardService';
import { selectIdToken } from '@/store/userSlice';
import type { TutorAction, TutorEvent } from '@api-types/ai';
import type { Box } from '@api-types/whiteboards';

export interface TutorAsk {
  action: TutorAction;
  prompt: string;
  pageId: string;
  picture?: string;
  room?: [number, number][];
  boxes?: Box[];
  style?: 'text' | 'visual';
  history: { role: 'user' | 'assistant'; text: string }[];
}

/** A line's event; null for a heartbeat or anything that is not one. */
export function eventOf(line: string): TutorEvent | null {
  if (line.trim() === '') {
    return null;
  }
  try {
    const event = JSON.parse(line) as TutorEvent;
    return typeof event.type === 'string' ? event : null;
  } catch {
    return null;
  }
}

export async function askTutor(
  workspaceId: string,
  boardId: string,
  ask: TutorAsk,
  onEvent: (event: TutorEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const body = JSON.stringify(ask);
  const path = `/stream/workspaces/${encodeURIComponent(workspaceId)}/whiteboards/${encodeURIComponent(boardId)}/ask`;
  const send = () =>
    fetch(`${baseURL}${path}`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Id-Token': selectIdToken() ?? '',
      },
      body,
    });
  let response = await send();
  if (response.status === 401) {
    // An ordinary call renews the session (api/instance.ts), then once more.
    await getAiKey(workspaceId);
    response = await send();
  }
  if (!response.ok || response.body === null) {
    onEvent({ type: 'error', code: response.status === 429 ? 'quota' : 'unavailable' });
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    rest += decoder.decode(value, { stream: !done });
    const lines = rest.split('\n');
    rest = done ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      const event = eventOf(line);
      if (event !== null) {
        onEvent(event);
      }
    }
    if (done) {
      return;
    }
  }
}
