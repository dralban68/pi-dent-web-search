/** Shared fixtures: a fake `fetch` for the test seam (specs/web-search.md#test-seam), and the call. */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SearchConfig } from "../lib/config.ts";
import { runWebSearch, type WebSearchOptions, type WebSearchParams } from "../lib/tool.ts";

export interface Recorded {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export type Reply = (request: Recorded) => Response | Promise<Response>;

/** A fetch that records each request and answers by the first route whose prefix matches. */
export function fakeFetch(routes: Record<string, Reply>) {
  const requests: Recorded[] = [];
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    for (const [name, value] of new Headers(init.headers).entries()) headers[name] = value;
    const request: Recorded = {
      url,
      method: init.method ?? "GET",
      headers,
      body: typeof init.body === "string" ? init.body : "",
    };
    requests.push(request);
    init.signal?.throwIfAborted();
    const prefix = Object.keys(routes).find((p) => url.startsWith(p));
    const reply = prefix === undefined ? undefined : routes[prefix];
    if (reply === undefined) throw new TypeError(`fetch failed (no route for ${url})`);
    return reply(request);
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

export function fixture(name: string): string {
  return readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
}

export const EXA_URL = "https://api.exa.ai/search";
export const PERPLEXITY_URL = "https://api.perplexity.ai/search";
export const BRAVE_URL = "https://api.search.brave.com/res/v1/web/search";
export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/";
export const REDIRECT_URL = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/";
export const DUCKDUCKGO_URL = "https://html.duckduckgo.com/html/";

/** A route answering with a result list of `urls` for any backend. */
export function results(urls: readonly string[]): Record<string, Reply> {
  const items = urls.map((url, i) => ({
    title: `Result ${i + 1}`,
    url,
    snippet: `Snippet ${i + 1}`,
  }));
  return {
    [EXA_URL]: () =>
      json({ results: items.map(({ title, url }) => ({ title, url, highlights: ["h"] })) }),
    [PERPLEXITY_URL]: () => json({ id: "x", results: items }),
    [BRAVE_URL]: () =>
      json({ web: { results: items.map(({ title, url }) => ({ title, url, description: "d" })) } }),
    [DUCKDUCKGO_URL]: () =>
      html(
        `<div id="links">${items
          .map(
            ({ title, url }) =>
              `<div class="result results_links web-result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(url)}&amp;rut=x">${title}</a></h2><a class="result__snippet">s</a></div>`,
          )
          .join("")}</div>`,
      ),
  };
}

export interface CallOptions {
  readonly config?: Partial<SearchConfig>;
  readonly env?: Record<string, string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
}

/** Calls the tool's core through the test seam; the environment defaults to empty. */
export function call(params: WebSearchParams, options: CallOptions = {}) {
  const seam: WebSearchOptions = {
    env: options.env ?? {},
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    now: options.now ?? (() => Date.parse("2026-11-26T12:00:00.000Z")),
  };
  return runWebSearch(
    params,
    { keys: {}, diagnostics: [], ...options.config },
    options.signal,
    seam,
  );
}

export function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((part) => part.text ?? "").join("\n");
}
