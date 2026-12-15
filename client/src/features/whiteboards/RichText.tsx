import { Fragment, useMemo } from 'react';
import katex from 'katex';

/** A formula between $ signs, or $$ signs, and the text around it. */
const FORMULA = /\$\$([^$]+)\$\$|\$([^$\n]+)\$/;

/** Models like **bold**. */
const bolded = (text: string | undefined) =>
  text
    ?.split(/\*\*([^*\n]+)\*\*/)
    .map((part, index) => (index % 2 === 0 ? part : <strong key={index}>{part}</strong>));

/** What the tutor said: plain text, with its formulas set. KaTeX runs untrusted. */
export function RichText({ text }: { text: string }) {
  const parts = useMemo(
    () =>
      // With two groups, split gives: text, $$ formula, $ formula, text, …
      (text.split(FORMULA) as (string | undefined)[]).map((part, index) => {
        if (index % 3 === 0) {
          return { text: part };
        }
        return part === undefined
          ? {}
          : {
              html: katex.renderToString(part, {
                throwOnError: false,
                trust: false,
                strict: 'ignore',
                maxSize: 20,
                maxExpand: 200,
              }),
            };
      }),
    [text],
  );
  return parts.map(({ text: plain, html }, index) =>
    html === undefined ? (
      <Fragment key={index}>{bolded(plain)}</Fragment>
    ) : (
      <bdi key={index} dir="ltr" dangerouslySetInnerHTML={{ __html: html }} />
    ),
  );
}
