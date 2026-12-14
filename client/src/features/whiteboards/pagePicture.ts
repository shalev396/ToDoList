/**
 * A page as a small picture, so the tutor can read handwriting and what is printed on it. Formulas
 * are left out: the tutor gets those as TeX and where they are.
 */
import { PAGE_WIDTH } from '@api-types/whiteboards.ts';

const WIDTH = 1000;
/** What the server takes (2.5 million characters), with room. */
const MAX_LENGTH = 2_300_000;

function loaded(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      resolve(image);
    };
    image.onerror = () => {
      reject(new Error('picture'));
    };
    image.src = src;
  });
}

async function background(url: string): Promise<ImageBitmap> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('picture');
  }
  return createImageBitmap(await response.blob());
}

/** Rows with nothing on them, at least this high, are room to write in. Page units. */
const ROOM_MIN = 90;
const ROOM_GAP = 16;

/** The empty bands of a page, top to bottom, from each row's "has ink". Exported for its test. */
export function emptyBands(inked: readonly boolean[], unit: number): [number, number][] {
  const bands: [number, number][] = [];
  let from = 0;
  for (let row = 0; row <= inked.length; row += 1) {
    if (row < inked.length && inked[row] !== true) {
      continue;
    }
    const band: [number, number] = [
      Math.round(from * unit + ROOM_GAP),
      Math.round(row * unit - ROOM_GAP),
    ];
    if (band[1] - band[0] >= ROOM_MIN) {
      bands.push(band);
    }
    from = row + 1;
  }
  return bands;
}

function bandsOf(context: CanvasRenderingContext2D): [number, number][] {
  const { width, height } = context.canvas;
  const { data } = context.getImageData(0, 0, width, height);
  const inked = Array.from({ length: height }, (_, row) => {
    for (let i = row * width * 4; i < (row + 1) * width * 4; i += 4) {
      // Paper scans are never quite white.
      if ((data[i] ?? 255) + (data[i + 1] ?? 255) + (data[i + 2] ?? 255) < 600) {
        return true;
      }
    }
    return false;
  });
  return emptyBands(inked, PAGE_WIDTH / width).slice(0, 20);
}

export interface PagePicture {
  picture?: string;
  /** Where nothing is printed or drawn, as [from y, to y]. */
  room?: [number, number][];
}

export async function pagePicture(
  pageId: string,
  height: number,
  backgroundUrl: string | null,
): Promise<PagePicture> {
  const svg = document.querySelector(
    `[data-page-id="${CSS.escape(pageId)}"] svg[data-board-shapes]`,
  );
  if (svg === null) {
    return {};
  }
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = Math.round((height / PAGE_WIDTH) * WIDTH);
  const context = canvas.getContext('2d');
  if (context === null) {
    return {};
  }
  try {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    if (backgroundUrl !== null) {
      context.drawImage(await background(backgroundUrl), 0, 0, canvas.width, canvas.height);
    }
    const source = new XMLSerializer().serializeToString(svg);
    const shapes = await loaded(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`);
    context.drawImage(shapes, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', 0.75);
    const room = bandsOf(context);
    return url.length <= MAX_LENGTH ? { picture: url, room } : { room };
  } catch {
    // The tutor still gets everything that has text.
    return {};
  }
}
