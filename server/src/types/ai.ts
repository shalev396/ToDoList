/** The tutor: its models, what a turn is asked, and what it answers, line by line. */
import type { DrawShape } from './whiteboards.js';

/** The models offered (OpenRouter ids). The first is the default. */
export const TUTOR_MODELS = [
  { id: 'google/gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'anthropic/claude-sonnet-5.5', label: 'Claude Sonnet 5.5' },
  { id: 'google/gemini-4-argon', label: 'Gemini 4 Argon' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5' },
] as const;
export type TutorModel = (typeof TUTOR_MODELS)[number]['id'];
export const TUTOR_MODEL_IDS = TUTOR_MODELS.map(({ id }) => id) as [TutorModel, ...TutorModel[]];
export const DEFAULT_TUTOR_MODEL: TutorModel = TUTOR_MODELS[0].id;

/** `chat` only talks; the others draw. */
export const TUTOR_ACTIONS = ['ask', 'hint', 'next', 'check', 'explain', 'chat'] as const;
export type TutorAction = (typeof TUTOR_ACTIONS)[number];

/** All anyone is ever told about a saved key: never the key, nor any part of it. */
export interface AiKeyStatus {
  connected: boolean;
  name: string | null;
  model: TutorModel;
  lastUsedAt: Date | null;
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
  | { type: 'shape'; pageId: string; shape: DrawShape }
  | { type: 'erase'; ids: string[] }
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
