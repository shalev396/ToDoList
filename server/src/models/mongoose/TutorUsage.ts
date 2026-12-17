import { randomUUID } from 'node:crypto';

import mongoose from 'mongoose';

import {
  TUTOR_USAGE_TABLE_NAME,
  type ITutorUsageRepository,
  type TutorUsageData,
} from '../definitions/TutorUsage.js';

type TutorUsageFields = Omit<TutorUsageData, 'id'> & { _id: string };

const tutorUsageSchema = new mongoose.Schema<TutorUsageFields>(
  {
    _id: { type: String, default: (): string => randomUUID() },
    workspaceId: { type: String, required: true },
    ownerUserId: { type: String, required: true },
    boardId: { type: String, required: true },
    model: { type: String, required: true },
    costUsd: { type: Number, required: true },
    promptTokens: { type: Number, required: true },
    completionTokens: { type: Number, required: true },
    ms: { type: Number, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: TUTOR_USAGE_TABLE_NAME },
);
tutorUsageSchema.index({ workspaceId: 1, ownerUserId: 1, createdAt: -1 });

export const TutorUsageMongoModel = mongoose.model<TutorUsageFields>(
  'TutorUsage',
  tutorUsageSchema,
);

export const TutorUsageRepository: ITutorUsageRepository = {
  async record(workspaceId, input) {
    await TutorUsageMongoModel.create({ _id: randomUUID(), workspaceId, ...input });
  },

  async sum(workspaceId, ownerUserId) {
    const [row] = await TutorUsageMongoModel.aggregate<{ spent: number }>([
      { $match: { workspaceId, ownerUserId } },
      { $group: { _id: null, spent: { $sum: '$costUsd' } } },
    ]);
    return row?.spent ?? 0;
  },

  async deleteForMember(workspaceId, ownerUserId) {
    await TutorUsageMongoModel.deleteMany({ workspaceId, ownerUserId });
  },

  async deleteForWorkspace(workspaceId) {
    await TutorUsageMongoModel.deleteMany({ workspaceId });
  },
};
