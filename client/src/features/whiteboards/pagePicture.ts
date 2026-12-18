/**
 * A page as a small picture, so the tutor can read handwriting, print and formulas. A formula is
 * HTML beside the SVG, so it is drawn into the canvas on its own, and its measured box goes with
 * the picture: KaTeX is taller than a guess from the TeX.
 */
import { PAGE_WIDTH, WRITE_LINE_HEIGHT, type Box } from '@api-types/whiteboards.ts';

/** The KaTeX sheet already loaded for the page, so a formula can be drawn into the picture. */
function katexStyles(): string {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const text = Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join('\n');
      if (text.includes('.katex')) {
        return text;
      }
    } catch {
      // A sheet from another origin cannot be read.
    }
  }
  return '';
}

const WIDTH = 1000;
const CROP_SCALE_MAX = 1.5;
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

/** A data URL of a big page is rejected by the browser. A blob is the same picture without that limit. */
async function svgImage(markup: string): Promise<HTMLImageElement | null> {
  const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    return await loaded(url);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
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

function bandsOf(context: CanvasRenderingContext2D, within: Box | null): [number, number][] {
  const { width: full, height } = context.canvas;
  const unit = PAGE_WIDTH / full;
  const left = within === null ? 0 : Math.floor(within.x / unit);
  const width = within === null ? full : Math.max(1, Math.floor(within.w / unit));
  const { data } = context.getImageData(left, 0, width, height);
  const inked = Array.from({ length: height }, (_, row) => {
    for (let i = row * width * 4; i < (row + 1) * width * 4; i += 4) {
      // Paper scans are never quite white.
      if ((data[i] ?? 255) + (data[i + 1] ?? 255) + (data[i + 2] ?? 255) < 600) {
        return true;
      }
    }
    return false;
  });
  return emptyBands(inked, unit).slice(0, 20);
}

export interface PagePicture {
  picture?: string;
  /** Where nothing is printed or drawn, as [from y, to y]. */
  room?: [number, number][];
  /** Measured formula boxes, in page units. */
  boxes?: { id: string; x: number; y: number; w: number; h: number }[];
}

/** Formulas are HTML, so they become their own SVG and are drawn with the shapes. */
async function formulaLayer(page: Element, height: number): Promise<HTMLImageElement | null> {
  const nodes = Array.from(page.querySelectorAll<HTMLElement>('[data-formula]'));
  if (nodes.length === 0) {
    return null;
  }
  const style = katexStyles();
  const bodies = nodes.map((node) => {
    const x = Number(node.dataset['x'] ?? 0);
    const y = Number(node.dataset['y'] ?? 0);
    return `<foreignObject x="${String(x)}" y="${String(y)}" width="1500" height="520"><div xmlns="http://www.w3.org/1999/xhtml"><style>${style}</style>${node.innerHTML}</div></foreignObject>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(PAGE_WIDTH)}" height="${String(height)}">${bodies.join('')}</svg>`;
  return svgImage(svg);
}

const INK_HEX: Readonly<Record<string, string>> = {
  ink: '#1c2230',
  blue: '#1d5fd1',
  red: '#cf2f2f',
  green: '#1c8046',
  gray: '#6b7280',
  yellow: '#e6b325',
};

/** Notes are HTML, so the picture paints them itself. Left to right here: the bidi algorithm orders Hebrew. */
function paintWriting(context: CanvasRenderingContext2D, page: Element): void {
  for (const node of Array.from(page.querySelectorAll<HTMLElement>('[data-writing]'))) {
    const x = Number(node.dataset['x'] ?? 0);
    const y = Number(node.dataset['y'] ?? 0);
    const size = Number(node.dataset['size'] ?? 40);
    context.fillStyle = INK_HEX[node.dataset['color'] ?? ''] ?? '#1c2230';
    context.font = `${String(size)}px "IBM Plex Sans Hebrew", sans-serif`;
    context.textAlign = 'left';
    context.textBaseline = 'top';
    context.direction = 'ltr';
    node.textContent.split('\n').forEach((line, index) => {
      context.fillText(line, x, y + size * WRITE_LINE_HEIGHT * index);
    });
  }
}

function formulaBoxes(page: Element): { id: string; x: number; y: number; w: number; h: number }[] {
  const rect = page.getBoundingClientRect();
  const scale = rect.width / PAGE_WIDTH || 1;
  return Array.from(page.querySelectorAll<HTMLElement>('[data-formula]')).flatMap((node) => {
    const id = node.dataset['formulaId'] ?? '';
    const box = node.getBoundingClientRect();
    if (id === '' || box.width <= 0) {
      return [];
    }
    return [
      {
        id,
        x: (box.left - rect.left) / scale,
        y: (box.top - rect.top) / scale,
        w: box.width / scale,
        h: box.height / scale,
      },
    ];
  });
}

/**
 * `crop`: only that part of the page, larger. `within`: the room is looked for in its columns only
 * (the area marked for the AI).
 */
export async function pagePicture(
  pageId: string,
  height: number,
  backgroundUrl: string | null,
  { crop = null, within = null }: { crop?: Box | null; within?: Box | null } = {},
): Promise<PagePicture> {
  const page = document.querySelector(`[data-page-id="${CSS.escape(pageId)}"]`);
  const svg = page?.querySelector('svg[data-board-shapes]');
  if (page === null || svg === null || svg === undefined) {
    return {};
  }
  const canvas = document.createElement('canvas');
  const part = crop ?? { x: 0, y: 0, w: PAGE_WIDTH, h: height };
  const fit = Math.min(WIDTH / Math.max(part.w, 1), CROP_SCALE_MAX, 1600 / Math.max(part.h, 1));
  canvas.width = Math.max(1, Math.round(part.w * fit));
  canvas.height = Math.max(1, Math.round(part.h * fit));
  const context = canvas.getContext('2d');
  if (context === null) {
    return {};
  }
  // The live ink is a CSS variable, which a copied SVG does not resolve, so the picture was blank
  // and the tutor wrote as if the page were empty. The fallback colour is the ink on white paper.
  const source = new XMLSerializer()
    .serializeToString(svg)
    .replace(/var\(--board-[a-z]+,\s*(#[0-9a-fA-F]{3,8})\)/g, '$1');
  const shapes = await svgImage(source);
  const formulas = await formulaLayer(page, height).catch(() => null);
  const paint = async (includeBackground: boolean): Promise<void> => {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.setTransform(fit, 0, 0, fit, -part.x * fit, -part.y * fit);
    if (includeBackground && backgroundUrl !== null) {
      context.drawImage(await background(backgroundUrl), 0, 0, PAGE_WIDTH, height);
    }
    if (shapes !== null) {
      context.drawImage(shapes, 0, 0, PAGE_WIDTH, height);
    }
    if (formulas !== null) {
      context.drawImage(formulas, 0, 0, PAGE_WIDTH, height);
    }
    paintWriting(context, page);
  };
  /** A document from another origin taints the canvas. The ink is still worth sending. */
  const encoded = async (): Promise<string> => {
    try {
      await paint(true);
      return canvas.toDataURL('image/jpeg', 0.72);
    } catch {
      await paint(false);
      return canvas.toDataURL('image/jpeg', 0.72);
    }
  };
  try {
    let url = await encoded();
    if (url.length > MAX_LENGTH) {
      url = canvas.toDataURL('image/jpeg', 0.45);
    }
    if (url.length > MAX_LENGTH) {
      url = canvas.toDataURL('image/jpeg', 0.3);
    }
    const boxes = formulaBoxes(page);
    const measured = boxes.length > 0 ? { boxes } : {};
    const picture = url.length <= MAX_LENGTH ? { picture: url } : {};
    if (crop !== null) {
      return { ...picture, ...measured };
    }
    const room = bandsOf(context, within);
    return { ...picture, room, ...measured };
  } catch {
    // The tutor still gets everything that has text.
    return {};
  }
}
