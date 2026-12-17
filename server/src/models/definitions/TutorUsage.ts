/** One tutor turn's cost. The prompt is never stored: only what OpenRouter charged and counted. */
export interface TutorUsageData {
  id: string;
  workspaceId: string;
  ownerUserId: string;
  boardId: string;
  model: string;
  /** US dollars. */
  costUsd: number;
  promptTokens: number;
  completionTokens: number;
  ms: number;
  createdAt: Date;
}

export interface ITutorUsageRepository {
  record(
    workspaceId: string,
    input: Omit<TutorUsageData, 'id' | 'workspaceId' | 'createdAt'>,
  ): Promise<void>;
  /** Dollars spent by this member in this workspace. */
  sum(workspaceId: string, ownerUserId: string): Promise<number>;
  deleteForMember(workspaceId: string, ownerUserId: string): Promise<void>;
  deleteForWorkspace(workspaceId: string): Promise<void>;
}

export const TUTOR_USAGE_TABLE_NAME = 'TutorUsage';
