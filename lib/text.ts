/**
 * Text cleaning (specs/web-search.md#cleaning).
 *
 * The character classes are copied from pi-dent-web-fetch `lib/text.ts`, MIT licensed, same
 * copyright holder (pi-dent-web-fetch `specs/web-fetch.md`, Section 6.4).
 */

import { parseHTML } from "linkedom";

/** Cc except tab and line feed, all of Cf, and the variation selectors. */
const INVISIBLE = /(?![\t\n])[\p{Cc}\p{Cf}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/gu;
const WHITE_SPACE = /\p{White_Space}+/gu;
const NOT_TEXT = "script, style, template, noscript";

export const SNIPPET_CHARS = 300;
const MIN_WORD_CUT = 150;

/** Step 1: tags removed and character references decoded once, as an HTML body's text. */
export function stripHtml(text: string): string {
  if (!/[<&]/.test(text)) return text;
  const { document } = parseHTML(`<!doctype html><html><head></head><body></body></html>`);
  const body = document.body;
  body.innerHTML = text;
  for (const element of body.querySelectorAll(NOT_TEXT)) element.remove();
  return body.textContent ?? "";
}

/** Steps 2 and 3: invisible characters removed, white space collapsed, trimmed. */
export function cleanLine(text: string): string {
  return text.replace(INVISIBLE, "").replace(WHITE_SPACE, " ").trim();
}

/** All of specs/web-search.md#cleaning for a string from a JSON body. */
export function cleanHtmlText(text: string): string {
  return cleanLine(stripHtml(text));
}

/** specs/web-search.md#cleaning: a snippet past the limit cut at a word boundary, with `…`. */
export function cutSnippet(snippet: string): string {
  if (snippet.length <= SNIPPET_CHARS) return snippet;
  const code = snippet.charCodeAt(SNIPPET_CHARS - 1);
  let cut = snippet.slice(0, code >= 0xd800 && code <= 0xdbff ? SNIPPET_CHARS - 1 : SNIPPET_CHARS);
  const space = cut.lastIndexOf(" ");
  if (space >= MIN_WORD_CUT) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}
