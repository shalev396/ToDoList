import { api } from '@/api/instance';
import type { ApiRequestConfig } from '@/types';
import type { ApiSuccessResponse } from '@api-types/api-contracts';
import type { AiKeyStatus, CatalogModel, ReasoningEffort, TutorModel } from '@api-types/ai';
import type { NotabilityNote, NotabilityStatus } from '@api-types/notability';
import type {
  AiBlock,
  Paper,
  Shape,
  WhiteboardChanges,
  WhiteboardDetail,
  WhiteboardPageView,
  WhiteboardView,
} from '@api-types/whiteboards';

/** The member's own whiteboards (server/src/routes/private/whiteboards.ts): another's is a 404. */
function boardPath(workspaceId: string, ...rest: string[]): string {
  const tail = rest.map((part) => `/${encodeURIComponent(part)}`).join('');
  return `/private/workspaces/${encodeURIComponent(workspaceId)}/whiteboards${tail}`;
}

type Answer<T> = Promise<T>;

async function read<T>(url: string, config?: ApiRequestConfig): Answer<T> {
  return (await api.get<ApiSuccessResponse<T>>(url, config)).data.data;
}

async function post<T>(url: string, body?: unknown, config?: ApiRequestConfig): Answer<T> {
  return (await api.post<ApiSuccessResponse<T>>(url, body, config)).data.data;
}

export const listWhiteboards = (wid: string, config?: ApiRequestConfig) =>
  read<WhiteboardView[]>(boardPath(wid), config);

export const createWhiteboard = (wid: string, title: string) =>
  post<WhiteboardDetail>(boardPath(wid), { title });

export const getWhiteboard = (wid: string, id: string, config?: ApiRequestConfig) =>
  read<WhiteboardDetail>(boardPath(wid, id), config);

export async function updateWhiteboard(
  wid: string,
  id: string,
  change: { title?: string; folder?: string | null; paper?: Paper; block?: AiBlock | null },
): Promise<void> {
  await api.patch(boardPath(wid, id), change);
}

export async function deleteWhiteboard(wid: string, id: string): Promise<void> {
  await api.delete(boardPath(wid, id));
}

export const getChanges = (wid: string, id: string, since: number, config?: ApiRequestConfig) =>
  read<WhiteboardChanges>(`${boardPath(wid, id, 'changes')}?since=${String(since)}`, config);

export const writeShapes = (
  wid: string,
  id: string,
  write: { upsert: { pageId: string; shape: Shape }[]; remove: string[] },
) => post<{ rev: number }>(boardPath(wid, id, 'shapes'), write, { suppressErrorToast: true });

export const addPage = (wid: string, id: string) =>
  post<WhiteboardPageView>(boardPath(wid, id, 'pages'));

export async function deletePage(wid: string, id: string, pageId: string): Promise<void> {
  await api.delete(boardPath(wid, id, 'pages', pageId));
}

export interface PictureUpload {
  url: string;
  fields: Record<string, string>;
  key: string;
}

export const pictureUploads = (wid: string, id: string, count: number) =>
  post<PictureUpload[]>(boardPath(wid, id, 'uploads'), { count, mimeType: 'image/jpeg' });

export interface ImportedPage {
  imageKey: string;
  width: number;
  height: number;
  text: string;
}

export const importDocument = (
  wid: string,
  id: string,
  title: string,
  pages: ImportedPage[],
  after?: string,
) =>
  post<unknown>(boardPath(wid, id, 'import'), {
    title,
    pages,
    ...(after === undefined ? {} : { after }),
  });

export const stopTutor = (wid: string, id: string) =>
  post<unknown>(boardPath(wid, id, 'stop'), {}, { suppressErrorToast: true });

// ─── The member's own OpenRouter key: a status is all that ever comes back ───

const keyPath = (wid: string): string => `/private/workspaces/${encodeURIComponent(wid)}/ai-key`;

export const getAiKey = (wid: string, config?: ApiRequestConfig) =>
  read<AiKeyStatus>(keyPath(wid), config);

export async function saveAiKey(
  wid: string,
  body: { key: string; name: string; model: TutorModel; effort?: ReasoningEffort },
): Promise<AiKeyStatus> {
  const config = { suppressErrorToast: true };
  return (await api.put<ApiSuccessResponse<AiKeyStatus>>(keyPath(wid), body, config)).data.data;
}

export async function setAiChoice(
  wid: string,
  choice: { model?: TutorModel; effort?: ReasoningEffort },
): Promise<AiKeyStatus> {
  return (await api.patch<ApiSuccessResponse<AiKeyStatus>>(keyPath(wid), choice)).data.data;
}

export const searchAiModels = (wid: string, q: string, id: string, config?: ApiRequestConfig) =>
  read<{ models: CatalogModel[] }>(
    `/private/workspaces/${encodeURIComponent(wid)}/ai-models?q=${encodeURIComponent(q)}&id=${encodeURIComponent(id)}`,
    config,
  );

export async function removeAiKey(wid: string): Promise<AiKeyStatus> {
  return (await api.delete<ApiSuccessResponse<AiKeyStatus>>(keyPath(wid))).data.data;
}

export async function removeDocument(wid: string, id: string, sourceId: string): Promise<void> {
  await api.delete(boardPath(wid, id, 'sources', sourceId));
}

// ─── The member's own Notability, read only ──────────────────────────────────

const notabilityPath = (wid: string, rest = ''): string =>
  `/private/workspaces/${encodeURIComponent(wid)}/notability${rest}`;

export const getNotability = (wid: string, config?: ApiRequestConfig) =>
  read<NotabilityStatus>(notabilityPath(wid), config);

export const startNotability = (wid: string, lng: 'en' | 'he') =>
  post<{ authorizeUrl: string }>(notabilityPath(wid, '/oauth/start'), { lng });

export async function removeNotability(wid: string): Promise<NotabilityStatus> {
  return (await api.delete<ApiSuccessResponse<NotabilityStatus>>(notabilityPath(wid))).data.data;
}

export const searchNotability = (wid: string, q: string, config?: ApiRequestConfig) =>
  read<NotabilityNote[]>(notabilityPath(wid, `/notes?q=${encodeURIComponent(q)}`), config);

export interface NotabilityFile {
  name: string;
  mime: string;
  base64: string;
}

export const attachNotabilityNote = (wid: string, id: string, note: NotabilityNote) =>
  post<{ files?: NotabilityFile[] }>(
    boardPath(wid, id, 'notability'),
    { noteId: note.id, title: note.title },
    { suppressErrorToast: true },
  );
