const SLOT = '\u0000';

/**
 * Splits a translated phrase around one of its values: the words before it and after it.
 *
 * A button whose visible text is shorter than its full name ("Copy" for "Copy MCP address") keeps
 * the visible text as part of its name: the rest goes in screen-reader-only text around it, and
 * no `aria-label` replaces the visible words (WCAG 2.5.3, axe `label-content-name-mismatch`). The
 * phrase is one translation, so each language puts the visible text where its grammar wants it.
 *
 *     const [before, after] = phraseAround((slot) => t('connect.copyLabel', { copy: slot, label }));
 */
export function phraseAround(phrase: (slot: string) => string): [string, string] {
  const text = phrase(SLOT);
  const at = text.indexOf(SLOT);
  // A phrase without the value: the visible text alone is the name.
  if (at === -1) {
    return ['', ''];
  }
  return [text.slice(0, at), text.slice(at + SLOT.length)];
}
