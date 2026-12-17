/**
 * A member's own OpenRouter key: the only code that seals or opens it. It is sealed with a fresh
 * data key under the stage's KMS key, bound to the workspace, this key's id and `openrouter`, and
 * opened for one turn at a time, inside `use`, which never returns it. What anyone may learn is
 * AiKeyStatus: that there is one, and the name its owner gave it.
 */
import { randomUUID } from 'node:crypto';

import { AppError } from '../../errors/AppError.js';
import { ValidationError } from '../../errors/ValidationError.js';
import { getAiKeyRepository, getTutorUsageRepository } from '../../models/index.js';
import { open, seal } from '../../services/crypto/envelope.js';
import { stageKeyProvider } from '../../services/crypto/stageKeyProvider.js';
import {
  DEFAULT_EFFORT,
  DEFAULT_TUTOR_MODEL,
  MODEL_ID,
  REASONING_EFFORTS,
  type AiKeyStatus,
  type ReasoningEffort,
  type TutorModel,
} from '../../types/ai.js';
import { AuditLog } from '../AuditLog.js';
import { AuditTarget } from '../base/AuditTarget.js';
import type { Caller } from '../base/Caller.js';
import { checkKey, OpenRouterError } from './openRouter.js';

const PROVIDER = 'openrouter';

const modelOf = (id: string | undefined): TutorModel =>
  id !== undefined && MODEL_ID.test(id) ? id : DEFAULT_TUTOR_MODEL;

const effortOf = (id: string | undefined): ReasoningEffort =>
  REASONING_EFFORTS.find((effort) => effort === id) ?? DEFAULT_EFFORT;

export const AiKey = {
  async status(caller: Caller): Promise<AiKeyStatus> {
    const [row, spent] = await Promise.all([
      (await getAiKeyRepository()).findMeta(caller.workspaceId, caller.userId),
      (await getTutorUsageRepository()).sum(caller.workspaceId, caller.userId),
    ]);
    return {
      connected: row !== null,
      name: row?.name ?? null,
      model: modelOf(row?.model),
      effort: effortOf(row?.effort),
      lastUsedAt: row?.lastUsedAt ?? null,
      spent,
    };
  },

  /** Checks the key with OpenRouter, then seals it over the one before. */
  async save(
    caller: Caller,
    input: { key: string; name: string; model: TutorModel; effort?: ReasoningEffort },
  ): Promise<AiKeyStatus> {
    // A name is shown back, so a key pasted into it by mistake must never be kept.
    if (input.name.includes(input.key) || /sk-or-/i.test(input.name)) {
      throw new ValidationError('name: this looks like the key itself');
    }
    try {
      await checkKey(input.key);
    } catch (error) {
      if (error instanceof OpenRouterError && (error.status === 401 || error.status === 403)) {
        throw new ValidationError('key: OpenRouter did not accept it');
      }
      throw new AppError(502, 'OpenRouter could not be reached. Try again in a moment.');
    }
    // One key per member: the new one takes the old one's place, in one write.
    const held = await (await getAiKeyRepository()).findMeta(caller.workspaceId, caller.userId);
    const id = held?.id ?? randomUUID();
    const context = { workspaceId: caller.workspaceId, integrationId: id, provider: PROVIDER };
    const plaintext = Buffer.from(input.key, 'utf8');
    try {
      await (
        await getAiKeyRepository()
      ).save(caller.workspaceId, {
        id,
        ownerUserId: caller.userId,
        name: input.name,
        model: modelOf(input.model),
        effort: input.effort ?? effortOf(held?.effort),
        enc: await seal(plaintext, context, stageKeyProvider()),
      });
    } finally {
      plaintext.fill(0);
    }
    await AuditLog.record(caller, 'ai_key.save', AuditTarget.of('ai_key', id));
    return AiKey.status(caller);
  },

  async setChoice(
    caller: Caller,
    choice: { model?: TutorModel; effort?: ReasoningEffort },
  ): Promise<AiKeyStatus> {
    const keys = await getAiKeyRepository();
    const patch = {
      ...(choice.model === undefined ? {} : { model: modelOf(choice.model) }),
      ...(choice.effort === undefined ? {} : { effort: choice.effort }),
    };
    if (!(await keys.setChoice(caller.workspaceId, caller.userId, patch))) {
      throw new AppError(404, 'Add an OpenRouter key first');
    }
    return AiKey.status(caller);
  },

  async remove(caller: Caller): Promise<void> {
    const keys = await getAiKeyRepository();
    const row = await keys.findMeta(caller.workspaceId, caller.userId);
    if (row === null) return;
    await keys.delete(caller.workspaceId, caller.userId);
    await AuditLog.record(caller, 'ai_key.remove', AuditTarget.of('ai_key', row.id));
  },

  /** Runs `fn` with the caller's own key and model; null when they have none. */
  async use<T>(
    caller: Caller,
    fn: (key: string, choice: { model: TutorModel; effort: ReasoningEffort }) => Promise<T>,
  ): Promise<T | null> {
    const keys = await getAiKeyRepository();
    const row = await keys.findSealedKey(caller.workspaceId, caller.userId);
    if (row === null) return null;
    const context = { workspaceId: row.workspaceId, integrationId: row.id, provider: PROVIDER };
    const plaintext = await open(
      row.enc as Parameters<typeof open>[0],
      context,
      stageKeyProvider(),
    );
    const key = plaintext.toString('utf8');
    plaintext.fill(0);
    await keys.touch(caller.workspaceId, caller.userId, new Date());
    return fn(key, { model: modelOf(row.model), effort: effortOf(row.effort) });
  },

  async forgetMember(workspaceId: string, userId: string): Promise<void> {
    await (await getAiKeyRepository()).delete(workspaceId, userId);
    await (await getTutorUsageRepository()).deleteForMember(workspaceId, userId);
  },

  async forgetWorkspace(workspaceId: string): Promise<void> {
    await (await getAiKeyRepository()).deleteForWorkspace(workspaceId);
    await (await getTutorUsageRepository()).deleteForWorkspace(workspaceId);
  },
};
