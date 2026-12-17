import mongoose from 'mongoose';

import { AI_KEY_TABLE_NAME, type AiKeyData, type IAiKeyRepository } from '../definitions/AiKey.js';
import type { CredentialEnvelope } from '../definitions/Credential.js';
import { uuidIdField } from './common.js';

type AiKeyFields = Omit<AiKeyData, 'id'> & { _id: string; enc?: CredentialEnvelope };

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

const aiKeySchema = new mongoose.Schema<AiKeyFields>(
  {
    _id: uuidIdField,
    workspaceId: text,
    ownerUserId: text,
    name: text,
    model: text,
    effort: { type: String, default: 'low' },
    lastUsedAt: { type: Date, default: null },
    // Never read unless asked for by name (findSealedKey).
    enc: { type: envelopeSchema, select: false },
  },
  { timestamps: true, collection: AI_KEY_TABLE_NAME },
);
aiKeySchema.index({ workspaceId: 1, ownerUserId: 1 }, { unique: true });

export const AiKeyMongoModel = mongoose.model<AiKeyFields>('AiKey', aiKeySchema);

function toData(doc: AiKeyFields): AiKeyData {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    ownerUserId: doc.ownerUserId,
    name: doc.name,
    model: doc.model,
    effort: doc.effort,
    lastUsedAt: doc.lastUsedAt ?? null,
  };
}

export const AiKeyRepository: IAiKeyRepository = {
  async findMeta(workspaceId, ownerUserId) {
    const doc = await AiKeyMongoModel.findOne({ workspaceId, ownerUserId }).lean<AiKeyFields>();
    return doc ? toData(doc) : null;
  },

  async findSealedKey(workspaceId, ownerUserId) {
    const doc = await AiKeyMongoModel.findOne({ workspaceId, ownerUserId })
      .select('+enc')
      .lean<AiKeyFields>();
    return doc?.enc === undefined ? null : { ...toData(doc), enc: doc.enc };
  },

  async save(workspaceId, { id, ownerUserId, name, model, effort, enc }) {
    // The ciphertext is bound to the id, so the caller sealed it for this very document.
    await AiKeyMongoModel.updateOne(
      { _id: id, workspaceId, ownerUserId },
      { $set: { name, model, effort, enc, lastUsedAt: null } },
      { upsert: true },
    );
  },

  async setChoice(workspaceId, ownerUserId, choice) {
    const $set: { model?: string; effort?: string } = {};
    if (choice.model !== undefined) $set.model = choice.model;
    if (choice.effort !== undefined) $set.effort = choice.effort;
    const result = await AiKeyMongoModel.updateOne({ workspaceId, ownerUserId }, { $set });
    return result.matchedCount > 0;
  },

  async touch(workspaceId, ownerUserId, at) {
    await AiKeyMongoModel.updateOne({ workspaceId, ownerUserId }, { $set: { lastUsedAt: at } });
  },

  async delete(workspaceId, ownerUserId) {
    const result = await AiKeyMongoModel.deleteOne({ workspaceId, ownerUserId });
    return result.deletedCount > 0;
  },

  async deleteForWorkspace(workspaceId) {
    await AiKeyMongoModel.deleteMany({ workspaceId });
  },
};
