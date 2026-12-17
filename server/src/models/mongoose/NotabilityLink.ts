import mongoose from 'mongoose';

import type { CredentialEnvelope } from '../definitions/Credential.js';
import {
  NOTABILITY_LINK_TABLE_NAME,
  type INotabilityLinkRepository,
  type NotabilityLinkData,
  type NotabilityPending,
} from '../definitions/NotabilityLink.js';
import { uuidIdField } from './common.js';

type LinkFields = Omit<NotabilityLinkData, 'id'> & {
  _id: string;
  pending?: NotabilityPending;
  enc?: CredentialEnvelope;
};

const text = { type: String, required: true };

const envelopeSchema = new mongoose.Schema<CredentialEnvelope>(
  {
    alg: text,
    keyProvider: text,
    kmsKeyArn: { type: String, default: null },
    keyVersion: { type: Number, required: true },
    wrappedDataKey: text,
    iv: text,
    authTag: text,
    ciphertext: text,
    aad: text,
  },
  { _id: false },
);

const pendingSchema = new mongoose.Schema<NotabilityPending>(
  {
    stateHash: text,
    browserHash: text,
    codeVerifier: text,
    clientId: text,
    lng: text,
    startedAt: { type: Date, required: true },
  },
  { _id: false },
);

const linkSchema = new mongoose.Schema<LinkFields>(
  {
    _id: uuidIdField,
    workspaceId: text,
    ownerUserId: text,
    clientId: { type: String, default: null },
    connected: { type: Boolean, default: false },
    expired: { type: Boolean, default: false },
    // Neither is read unless asked for by name.
    pending: { type: pendingSchema, select: false },
    enc: { type: envelopeSchema, select: false },
  },
  { timestamps: true, collection: NOTABILITY_LINK_TABLE_NAME },
);
linkSchema.index({ workspaceId: 1, ownerUserId: 1 }, { unique: true });
linkSchema.index({ 'pending.stateHash': 1 }, { sparse: true });

export const NotabilityLinkMongoModel = mongoose.model<LinkFields>('NotabilityLink', linkSchema);

function toData(doc: LinkFields): NotabilityLinkData {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    ownerUserId: doc.ownerUserId,
    clientId: doc.clientId,
    connected: doc.connected,
    expired: doc.expired,
  };
}

export const NotabilityLinkRepository: INotabilityLinkRepository = {
  async findMeta(workspaceId, ownerUserId) {
    const doc = await NotabilityLinkMongoModel.findOne({
      workspaceId,
      ownerUserId,
    }).lean<LinkFields>();
    return doc ? toData(doc) : null;
  },

  async findSealedTokens(workspaceId, ownerUserId) {
    const doc = await NotabilityLinkMongoModel.findOne({ workspaceId, ownerUserId })
      .select('+enc')
      .lean<LinkFields>();
    return doc?.enc === undefined ? null : { ...toData(doc), enc: doc.enc };
  },

  async begin(workspaceId, ownerUserId, pending) {
    await NotabilityLinkMongoModel.updateOne(
      { workspaceId, ownerUserId },
      { $set: { pending } },
      { upsert: true, setDefaultsOnInsert: true },
    );
  },

  async claim(stateHash) {
    const doc = await NotabilityLinkMongoModel.findOneAndUpdate(
      { 'pending.stateHash': stateHash },
      { $unset: { pending: 1 } },
      { returnDocument: 'before' },
    )
      .select('+pending')
      .lean<LinkFields>();
    return doc?.pending === undefined ? null : { ...toData(doc), pending: doc.pending };
  },

  async saveTokens(workspaceId, id, clientId, enc) {
    const result = await NotabilityLinkMongoModel.updateOne(
      { _id: id, workspaceId },
      { $set: { clientId, enc, connected: true, expired: false } },
    );
    return result.matchedCount > 0;
  },

  async setExpired(workspaceId, id) {
    await NotabilityLinkMongoModel.updateOne(
      { _id: id, workspaceId },
      { $set: { expired: true, connected: false }, $unset: { enc: 1 } },
    );
  },

  async delete(workspaceId, ownerUserId) {
    const result = await NotabilityLinkMongoModel.deleteOne({ workspaceId, ownerUserId });
    return result.deletedCount > 0;
  },

  async deleteForWorkspace(workspaceId) {
    await NotabilityLinkMongoModel.deleteMany({ workspaceId });
  },
};
