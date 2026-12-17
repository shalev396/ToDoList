/**
 * A PDF onto a board, once: the browser draws each page as a picture and reads its text, so the
 * file is never sent again, to the server or to a model.
 */
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import {
  importDocument,
  pictureUploads,
  type ImportedPage,
} from '@/api/services/whiteboardService';
import { PAGE_HEIGHT_MAX, PAGE_WIDTH, PAGES_MAX } from '@api-types/whiteboards';

export class ImportError extends Error {
  readonly code: 'notPdf' | 'tooManyPages' | 'failed';

  constructor(code: ImportError['code']) {
    super(code);
    this.name = 'ImportError';
    this.code = code;
  }
}

/** Sharp enough to zoom into, and still small. */
const QUALITY = 0.82;
const TEXT_MAX = 40_000;

function jpegOf(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob === null) {
          reject(new ImportError('failed'));
        } else {
          resolve(blob);
        }
      },
      'image/jpeg',
      QUALITY,
    );
  });
}

async function send(
  { url, fields }: { url: string; fields: Record<string, string> },
  canvas: HTMLCanvasElement,
): Promise<void> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    form.append(name, value);
  }
  form.append('file', await jpegOf(canvas));
  // A bare fetch: no token of ours goes to S3.
  const sent = await fetch(url, { method: 'POST', body: form }).catch(() => null);
  if (sent?.ok !== true) {
    throw new ImportError('failed');
  }
}

const titleOf = (file: File, otherwise: string): string => {
  const title = file.name
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .trim()
    .slice(0, 200);
  return title === '' ? otherwise : title;
};

/** A photo of an exercise, as a page as wide as the others. */
async function importPicture(
  workspaceId: string,
  boardId: string,
  file: File,
  afterPageId?: string,
): Promise<void> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new ImportError('notPdf');
  });
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_WIDTH;
  // A very long screenshot is cut where a page's height ends.
  canvas.height = Math.min(
    PAGE_HEIGHT_MAX,
    Math.round((picture.height / picture.width) * PAGE_WIDTH),
  );
  const context = canvas.getContext('2d');
  const [upload] = await pictureUploads(workspaceId, boardId, 1);
  if (context === null || upload === undefined) {
    throw new ImportError('failed');
  }
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, PAGE_WIDTH, (picture.height / picture.width) * PAGE_WIDTH);
  await send(upload, canvas);
  await importDocument(
    workspaceId,
    boardId,
    titleOf(file, 'Photo'),
    [{ imageKey: upload.key, width: canvas.width, height: canvas.height, text: '' }],
    afterPageId,
  );
}

/** A PDF or a picture. */
export async function importFile(
  workspaceId: string,
  boardId: string,
  file: File,
  onProgress: (done: number, of: number) => void,
  afterPageId?: string,
): Promise<void> {
  if (!file.type.startsWith('image/')) {
    await importPdf(workspaceId, boardId, file, onProgress, afterPageId);
    return;
  }
  onProgress(0, 1);
  await importPicture(workspaceId, boardId, file, afterPageId);
  onProgress(1, 1);
}

async function importPdf(
  workspaceId: string,
  boardId: string,
  file: File,
  onProgress: (done: number, of: number) => void,
  afterPageId?: string,
): Promise<void> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({
    data: await file.arrayBuffer(),
    // Served with the app (vite.config.ts), fetched only by a PDF that needs them.
    wasmUrl: '/pdfjs/wasm/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    cMapUrl: '/pdfjs/cmaps/',
  });
  try {
    const pdf = await task.promise.catch(() => {
      throw new ImportError('notPdf');
    });
    if (pdf.numPages > PAGES_MAX) {
      throw new ImportError('tooManyPages');
    }
    onProgress(0, pdf.numPages);
    const uploads = await pictureUploads(workspaceId, boardId, pdf.numPages);
    const pages: ImportedPage[] = [];
    const canvas = document.createElement('canvas');
    for (const [index, upload] of uploads.entries()) {
      const page = await pdf.getPage(index + 1);
      const natural = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: PAGE_WIDTH / natural.width });
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      await send(upload, canvas);
      const { items } = await page.getTextContent();
      const text = items
        .filter((item): item is TextItem => 'str' in item)
        .map((item) => `${item.str}${item.hasEOL ? '\n' : ''}`)
        .join('')
        .slice(0, TEXT_MAX);
      pages.push({ imageKey: upload.key, width: canvas.width, height: canvas.height, text });
      page.cleanup();
      onProgress(index + 1, pdf.numPages);
    }
    await importDocument(workspaceId, boardId, titleOf(file, 'PDF'), pages, afterPageId);
  } finally {
    await task.destroy();
  }
}
