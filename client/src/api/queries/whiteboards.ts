import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/api/queries/keys';
import { QUERY_STALE_TIME_PRIVATE_MS } from '@/api/queries/queryOptions';
import {
  createWhiteboard,
  deleteWhiteboard,
  getAiKey,
  getNotability,
  getWhiteboard,
  listWhiteboards,
  removeAiKey,
  removeNotability,
  saveAiKey,
  searchNotability,
  setAiChoice,
} from '@/api/services/whiteboardService';
import type { AiKeyStatus, ReasoningEffort, TutorModel } from '@api-types/ai';

export function useWhiteboards(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.whiteboards(workspaceId),
    queryFn: ({ signal }) => listWhiteboards(workspaceId, { signal, suppressErrorToast: true }),
  });
}

/**
 * One open whiteboard, read once: from then on the board asks for changes itself
 * (features/whiteboards/BoardView.tsx). Forgotten on leaving, so opening it again reads it afresh.
 */
export function useWhiteboard(workspaceId: string, id: string) {
  return useQuery({
    queryKey: queryKeys.whiteboard(workspaceId, id),
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => getWhiteboard(workspaceId, id, { signal, suppressErrorToast: true }),
  });
}

function useListChange<V, R>(workspaceId: string, mutationFn: (variables: V) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.whiteboards(workspaceId) }),
  });
}

export const useCreateWhiteboard = (workspaceId: string) =>
  useListChange(workspaceId, (title: string) => createWhiteboard(workspaceId, title));

export const useDeleteWhiteboard = (workspaceId: string) =>
  useListChange(workspaceId, (id: string) => deleteWhiteboard(workspaceId, id));

export function useAiKey(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.aiKey(workspaceId),
    staleTime: QUERY_STALE_TIME_PRIVATE_MS,
    queryFn: ({ signal }) => getAiKey(workspaceId, { signal, suppressErrorToast: true }),
  });
}

function useAiKeyChange<V>(
  workspaceId: string,
  mutationFn: (variables: V) => Promise<AiKeyStatus>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // The key itself is in the mutation's variables: nothing of it is kept once it is done.
    gcTime: 0,
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.aiKey(workspaceId), status);
    },
  });
}

export const useSaveAiKey = (workspaceId: string) =>
  useAiKeyChange(
    workspaceId,
    (body: { key: string; name: string; model: TutorModel; effort?: ReasoningEffort }) =>
      saveAiKey(workspaceId, body),
  );

export const useSetAiChoice = (workspaceId: string) =>
  useAiKeyChange(workspaceId, (choice: { model?: TutorModel; effort?: ReasoningEffort }) =>
    setAiChoice(workspaceId, choice),
  );

export const useRemoveAiKey = (workspaceId: string) =>
  useAiKeyChange<undefined>(workspaceId, () => removeAiKey(workspaceId));

export function useNotability(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.notability(workspaceId),
    queryFn: ({ signal }) => getNotability(workspaceId, { signal, suppressErrorToast: true }),
  });
}

export function useNotabilityNotes(workspaceId: string, query: string) {
  return useQuery({
    queryKey: queryKeys.notabilityNotes(workspaceId, query),
    retry: false,
    queryFn: ({ signal }) =>
      searchNotability(workspaceId, query, { signal, suppressErrorToast: true }),
  });
}

export function useRemoveNotability(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => removeNotability(workspaceId),
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.notability(workspaceId), status);
    },
  });
}
