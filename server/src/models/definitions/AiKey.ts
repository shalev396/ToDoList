/** A member's own OpenRouter key in one workspace, sealed (services/crypto/envelope.ts). */
import type { CredentialEnvelope } from './Credential.js';

export interface AiKeyData {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  /** What the member calls it. */
  name: string;
  model: string;
  /** How hard that model is asked to think. */
  effort: string;
  lastUsedAt: Date | null;
}

export interface IAiKeyRepository {
  /** Without the ciphertext. */
  findMeta(workspaceId: string, ownerUserId: string): Promise<AiKeyData | null>;
  /** With it: only classes/ai/AiKey.ts may call this. */
  findSealedKey(
    workspaceId: string,
    ownerUserId: string,
  ): Promise<(AiKeyData & { enc: CredentialEnvelope }) | null>;
  /** Replaces the member's key: one each per workspace. */
  save(
    workspaceId: string,
    input: Omit<AiKeyData, 'lastUsedAt' | 'workspaceId'> & { enc: CredentialEnvelope },
  ): Promise<void>;
  setChoice(
    workspaceId: string,
    ownerUserId: string,
    choice: { model?: string; effort?: string },
  ): Promise<boolean>;
  touch(workspaceId: string, ownerUserId: string, at: Date): Promise<void>;
  delete(workspaceId: string, ownerUserId: string): Promise<boolean>;
  deleteForWorkspace(workspaceId: string): Promise<void>;
}

export const AI_KEY_TABLE_NAME = 'AiKeys';
