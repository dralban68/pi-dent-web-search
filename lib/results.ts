/** Cleaning, URLs, site and count (specs/web-search.md#results). */

import type { RawResult } from "./backends.ts";
import { redact } from "./http.ts";
import { cleanHtmlText, cleanLine, cutSnippet } from "./text.ts";

export interface SearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export interface Processed {
  readonly results: readonly SearchResult[];
  readonly notices: readonly string[];
}

export interface ProcessOptions {
  readonly backend: string;
  readonly nativeSite: boolean;
  readonly site?: string | undefined;
  readonly count: number;
  /** The key of the call, redacted from every field (specs/web-search.md#keys). */
  readonly key?: string | undefined;
}

/** The serialised URL when it is absolute `http` or `https` (specs/web-search.md#urls). */
function httpUrl(text: string): URL | undefined {
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    // specs/web-search.md#urls: a result whose URL does not parse is dropped and counted.
    return undefined;
  }
}

export function inSite(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

export function processResults(raw: readonly RawResult[], options: ProcessOptions): Processed {
  const notices: string[] = [];
  let invalid = 0;
  let duplicates = 0;
  let outside = 0;
  const seen = new Set<string>();
  const kept: { result: SearchResult; host: string }[] = [];
  for (const item of raw) {
    const url = httpUrl(item.url);
    if (url === undefined) {
      invalid += 1;
      continue;
    }
    const withoutFragment = new URL(url.href);
    withoutFragment.hash = "";
    if (seen.has(withoutFragment.href)) {
      duplicates += 1;
      continue;
    }
    seen.add(withoutFragment.href);
    const clean = item.html ? cleanHtmlText : cleanLine;
    // Redacted after cleaning, so a key split by tags or zero-width characters is found; before the cut.
    const title = redact(clean(item.title), options.key);
    kept.push({
      result: {
        title: title === "" ? "(untitled)" : title,
        url: redact(url.href, options.key),
        snippet: cutSnippet(redact(clean(item.snippet), options.key)),
      },
      host: url.hostname,
    });
  }
  if (invalid > 0) notices.push(`Dropped ${invalid} results without an http or https URL.`);
  if (duplicates > 0) notices.push(`Dropped ${duplicates} duplicate results.`);

  let inside = kept;
  const site = options.site;
  if (site !== undefined) {
    inside = kept.filter((entry) => inSite(entry.host, site));
    outside = kept.length - inside.length;
    if (!options.nativeSite) {
      notices.push(
        `Site: ${options.backend} cannot restrict a search to ${site}; its results were filtered afterwards, ${outside} dropped.`,
      );
    } else if (outside > 0) {
      notices.push(`Site: dropped ${outside} results outside ${site}.`);
    }
  }
  return {
    results: inside.slice(0, options.count).map((entry) => entry.result),
    notices,
  };
}
