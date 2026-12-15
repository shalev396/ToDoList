/** A member's own Notability sign-in in one workspace; its tokens sealed (crypto/envelope.ts). */
import type { CredentialEnvelope } from './Credential.js';

/** A sign-in on its way: single use, ten minutes, bound to one browser. */
export interface NotabilityPending {
  /** SHA-256 (hex) of the `state` and of the browser's cookie; neither is kept itself. */
  stateHash: string;
  browserHash: string;
  codeVerifier: string;
  clientId: string;
  lng: string;
  startedAt: Date;
}

export interface NotabilityLinkData {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  /** What Notability registered this connection as; null until one is made. */
  clientId: string | null;
  connected: boolean;
  expired: boolean;
}

export interface INotabilityLinkRepository {
  /** Without the ciphertext and without a sign-in on its way. */
  findMeta(workspaceId: string, ownerUserId: string): Promise<NotabilityLinkData | null>;
  /** The ciphertext: only classes/notability/NotabilityLink.ts may call this. */
  findSealedTokens(
    workspaceId: string,
    ownerUserId: string,
  ): Promise<(NotabilityLinkData & { enc: CredentialEnvelope }) | null>;
  /** The member's row, made if there is none; a connection it holds stays until a new one. */
  begin(workspaceId: string, ownerUserId: string, pending: NotabilityPending): Promise<void>;
  /** Global (the public callback knows the state only), and once: the pending part is removed. */
  claim(stateHash: string): Promise<(NotabilityLinkData & { pending: NotabilityPending }) | null>;
  /** False when the row is gone (disconnected, or the member left, meanwhile). */
  saveTokens(
    workspaceId: string,
    id: string,
    clientId: string,
    enc: CredentialEnvelope,
  ): Promise<boolean>;
  setExpired(workspaceId: string, id: string): Promise<void>;
  delete(workspaceId: string, ownerUserId: string): Promise<boolean>;
  deleteForWorkspace(workspaceId: string): Promise<void>;
}

export const NOTABILITY_LINK_TABLE_NAME = 'NotabilityLinks';
