/** The tutor: what a turn is asked, and what it answers, line by line. */
import type { Shape, ShapeAuthor } from './whiteboards.js';

/**
 * An OpenRouter model id, `author/name`. The catalog is OpenRouter's own list; this only rejects
 * a value that could not be one.
 */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,64}\/[A-Za-z0-9][A-Za-z0-9._:@+/-]{0,80}$/;
/** Whatever the member picked, when it is a model id. The catalog is not a list we keep. */
export type TutorModel = string;
export const DEFAULT_TUTOR_MODEL: TutorModel = 'google/gemini-3.8-flash';

/** How much the model thinks before the first stroke. Off sends no reasoning request. */
export const REASONING_EFFORTS = ['off', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export const DEFAULT_EFFORT: ReasoningEffort = 'low';

/** One row of OpenRouter's public model list. */
export interface CatalogModel {
  id: string;
  name: string;
  /** The model lists reasoning among its supported parameters. */
  reasoning: boolean;
}

/** `chat` only talks; the others draw. */
export const TUTOR_ACTIONS = ['ask', 'hint', 'next', 'check', 'explain', 'chat'] as const;
export type TutorAction = (typeof TUTOR_ACTIONS)[number];

/** All anyone is ever told about a saved key: never the key, nor any part of it. */
export interface AiKeyStatus {
  connected: boolean;
  name: string | null;
  model: TutorModel;
  effort: ReasoningEffort;
  lastUsedAt: Date | null;
  /** Dollars this member's turns have cost in this workspace. */
  spent: number;
}

export type TutorErrorCode =
  | 'no_key'
  | 'key_refused'
  | 'no_credit'
  | 'busy'
  | 'quota'
  | 'unavailable'
  | 'empty';

/** One line of a turn's stream (newline-delimited JSON). */
export type TutorEvent =
  | { type: 'say'; text: string }
  | { type: 'shape'; pageId: string; shape: Shape; author?: ShapeAuthor }
  | { type: 'erase'; ids: string[] }
  /** A blank page the turn added so the answer could continue. */
  | {
      type: 'page';
      pageId: string;
      /** Insert it after this page. Absent: it is the last page. */ after?: string;
    }
  /** A page the turn removed: it had no student ink and no document. */
  | { type: 'drop'; pageId: string }
  | { type: 'error'; code: TutorErrorCode }
  | {
      type: 'done';
      /** The whiteboard's revision after the turn. */
      rev: number;
      /** Milliseconds to the first thing said or drawn; null when nothing was. */
      firstMs: number | null;
      ms: number;
      /** What OpenRouter charged the key, in US dollars, when it said. */
      cost: number | null;
    };
