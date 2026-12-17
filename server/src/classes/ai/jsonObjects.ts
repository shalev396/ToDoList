/**
 * Complete top-level JSON objects out of text that arrives in pieces: one per line as asked, or
 * spread over lines, inside a code fence or an array, as models sometimes write them. Anything
 * between objects is skipped, and an object that does not parse is dropped, so one bad line never
 * costs the rest.
 */
/** An object longer than this is not one of ours. */
const OBJECT_MAX = 20_000;

/** In TeX a lone backslash is a command's: models forget that JSON wants it doubled. */
const LONE_BACKSLASH = /(?<!\\)\\(?=[a-zA-Z]{2,}|[,;:! {}])/g;

const doubled = (text: string): string => text.replace(LONE_BACKSLASH, '\\\\');

/** The list the objects come in when the model is held to JSON: opened, not taken as one. */
const LIST = /^\{\s*"(?:ops|steps)"\s*:\s*\[$/;

function parsed(text: string): unknown {
  const source = /"op"\s*:\s*"math"/.test(text)
    ? doubled(text)
    : /"say"\s*:/.test(text)
      ? text.replace(/\$[^$]+\$/g, doubled)
      : text;
  try {
    return JSON.parse(source) as unknown;
  } catch {
    return null;
  }
}

export class JsonObjects {
  #text = '';
  #depth = 0;
  #inString = false;
  #escaped = false;

  /** The objects this piece completes. */
  feed(piece: string): unknown[] {
    const found: unknown[] = [];
    for (const char of piece) {
      if (this.#depth === 0) {
        if (char !== '{') continue;
        this.#text = '';
      }
      this.#text += char;
      if (this.#inString) {
        if (this.#escaped) this.#escaped = false;
        else if (char === '\\') this.#escaped = true;
        else if (char === '"') this.#inString = false;
      } else if (char === '"') this.#inString = true;
      else if (char === '{') this.#depth += 1;
      else if (char === '[' && this.#depth === 1 && LIST.test(this.#text)) this.#depth = 0;
      else if (char === '}') {
        this.#depth -= 1;
        if (this.#depth === 0) {
          const object = parsed(this.#text);
          if (object !== null) found.push(object);
        }
      }
      if (this.#text.length > OBJECT_MAX) {
        this.#depth = 0;
        this.#inString = false;
        this.#text = '';
      }
    }
    return found;
  }
}
