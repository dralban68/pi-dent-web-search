/**
 * The backends (specs/web-search.md#custom, specs/web-search.md#exa, specs/web-search.md#perplexity, specs/web-search.md#brave, specs/web-search.md#google and specs/web-search.md#duckduckgo): each one's request and the results
 * read from its response, before the cleaning of specs/web-search.md#results.
 */

import { readFile, stat } from "node:fs/promises";

import { parseHTML } from "linkedom";

import type { CustomSetting } from "./config.ts";
import {
  BackendFailure,
  CUSTOM_TIMEOUT_MS,
  Cancelled,
  DEFAULT_TIMEOUT_MS,
  USER_AGENT,
  combined,
  isOk,
  parseJson,
  requestError,
  send,
  statusFailure,
  type CallScope,
} from "./http.ts";
import { DAY_MS, RECENCY_DAYS, isBearerToken, type BackendName, type Recency } from "./names.ts";

export const DEFAULT_GOOGLE_MODEL = "gemini-3.5-flash-lite";
export const REDIRECT_TIMEOUT_MS = 5000;
const REDIRECT_HOST = "vertexaisearch.cloud.google.com";
const DUCKDUCKGO_URL = "https://html.duckduckgo.com/html/";

/** A result as the backend gave it; `html` says whether specs/web-search.md#cleaning step 1 applies. */
export interface RawResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly html: boolean;
}

export interface SearchInput {
  readonly query: string;
  readonly count: number;
  readonly site?: string | undefined;
  readonly recency?: Recency | undefined;
  readonly key?: string | undefined;
  readonly googleModel?: string | undefined;
  /** The request URL of `custom` (specs/web-search.md#custom). */
  readonly customUrl?: string | undefined;
  readonly now: () => number;
}

export interface BackendAnswer {
  readonly results: readonly RawResult[];
  readonly notices: readonly string[];
}

export interface Backend {
  readonly name: BackendName;
  /** specs/web-search.md#keys: whether `site` and `recency` are sent natively. */
  readonly nativeSite: boolean;
  readonly nativeRecency: boolean;
  /** The JSON paths of the error message's parts (specs/web-search.md#requests); empty for none. */
  readonly messagePaths: readonly (readonly string[])[];
  /** The call's time limit in ms (specs/web-search.md#requests). */
  readonly timeLimitMs: number;
  search(input: SearchInput, scope: CallScope): Promise<BackendAnswer>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function withSite(query: string, site: string | undefined): string {
  return site === undefined ? query : `${query} site:${site}`;
}

/** The array at `key` of a JSON object body, or the unparsable failure. */
function arrayOf(body: unknown, key: string, label: string): unknown[] {
  if (!isRecord(body)) throw new BackendFailure("unparsable response: the body is not an object");
  const value = body[key];
  if (!Array.isArray(value)) throw new BackendFailure(`unparsable response: no ${label} array`);
  return value;
}

async function postJson(
  backend: Backend,
  scope: CallScope,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  const response = await send(scope, {
    url,
    method: "POST",
    accept: "application/json",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!isOk(response.status)) throw statusFailure(response, backend.messagePaths, scope.key);
  return parseJson(response.text);
}

/** The request body of specs/web-search.md#exa, shared with specs/web-search.md#custom. */
function exaBody(input: SearchInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    query: input.query,
    type: "auto",
    numResults: input.count,
    contents: { highlights: true },
  };
  if (input.site !== undefined) body.includeDomains = [input.site];
  if (input.recency !== undefined) {
    body.startPublishedDate = new Date(
      input.now() - RECENCY_DAYS[input.recency] * DAY_MS,
    ).toISOString();
  }
  return body;
}

function highlightsOf(item: Record<string, unknown>): string {
  return Array.isArray(item.highlights)
    ? item.highlights.filter((h): h is string => typeof h === "string").join(" ")
    : "";
}

/** The results of an Exa-shaped body, each snippet from `snippetOf` (specs/web-search.md#exa). */
function exaResults(
  json: unknown,
  snippetOf: (item: Record<string, unknown>) => string,
): BackendAnswer {
  const results = arrayOf(json, "results", "results")
    .filter(isRecord)
    .map((item) => ({
      title: text(item.title),
      url: text(item.url),
      snippet: snippetOf(item),
      html: true,
    }));
  return { results, notices: [] };
}

const exa: Backend = {
  name: "exa",
  nativeSite: true,
  nativeRecency: true,
  messagePaths: [["error"]],
  timeLimitMs: DEFAULT_TIMEOUT_MS,
  async search(input, scope) {
    const json = await postJson(
      this,
      scope,
      "https://api.exa.ai/search",
      { "x-api-key": input.key ?? "" },
      exaBody(input),
    );
    return exaResults(json, highlightsOf);
  },
};

function cannotRead(error: unknown): BackendFailure {
  const code = isRecord(error) && typeof error.code === "string" ? error.code : "unknown";
  return new BackendFailure(`cannot read webSearch.custom.bearerTokenFile: ${code}`);
}

/** Settles with `work()`, or rejects as soon as `signal` aborts; the listener is removed after. */
async function untilAborted<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (signal.aborted) throw new Error("aborted");
  let onAbort = (): void => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** The file's content, when the path is a regular file; it is not opened otherwise (specs/web-search.md#custom). */
async function readTokenFile(path: string, signal: AbortSignal): Promise<string> {
  const info = await stat(path).catch((error: unknown) => {
    throw cannotRead(error);
  });
  if (!info.isFile()) {
    throw new BackendFailure("webSearch.custom.bearerTokenFile is not a regular file");
  }
  return readFile(path, { encoding: "utf8", signal }).catch((error: unknown) => {
    throw cannotRead(error);
  });
}

/** The token of `custom`: its setting, or the file's content read anew for this call (specs/web-search.md#custom). */
export async function bearerTokenOf(
  setting: CustomSetting | undefined,
  scope: CallScope,
): Promise<string> {
  if (setting === undefined) throw new BackendFailure("custom is not configured");
  if ("token" in setting) return setting.token;
  const path = setting.tokenFile;
  const signal = combined(scope);
  let content: string;
  try {
    content = await untilAborted(signal, () => readTokenFile(path, signal));
  } catch (error) {
    if (error instanceof BackendFailure) throw error;
    throw requestError(scope, error);
  }
  const token = content.trim();
  if (!isBearerToken(token)) {
    throw new BackendFailure("webSearch.custom.bearerTokenFile does not hold a bearer token");
  }
  return token;
}

/** The `custom` endpoint: Exa's request, its snippet from the first non-empty source (specs/web-search.md#custom). */
const custom: Backend = {
  name: "custom",
  nativeSite: true,
  nativeRecency: true,
  messagePaths: [
    ["error", "code"],
    ["error", "message"],
  ],
  timeLimitMs: CUSTOM_TIMEOUT_MS,
  async search(input, scope) {
    if (input.customUrl === undefined) throw new BackendFailure("custom is not configured");
    const json = await postJson(
      this,
      scope,
      input.customUrl,
      { Authorization: `Bearer ${input.key ?? ""}` },
      exaBody(input),
    );
    return exaResults(
      json,
      (item) =>
        [highlightsOf(item), text(item.summary), text(item.text)].find((s) => s.trim() !== "") ??
        "",
    );
  },
};

const perplexity: Backend = {
  name: "perplexity",
  nativeSite: true,
  nativeRecency: true,
  messagePaths: [["error", "message"]],
  timeLimitMs: DEFAULT_TIMEOUT_MS,
  async search(input, scope) {
    const body: Record<string, unknown> = { query: input.query, max_results: input.count };
    if (input.site !== undefined) body.search_domain_filter = [input.site];
    if (input.recency !== undefined) body.search_recency_filter = input.recency;
    const json = await postJson(
      this,
      scope,
      "https://api.perplexity.ai/search",
      { Authorization: `Bearer ${input.key ?? ""}` },
      body,
    );
    const results = arrayOf(json, "results", "results")
      .filter(isRecord)
      .map((item) => ({
        title: text(item.title),
        url: text(item.url),
        snippet: text(item.snippet),
        html: true,
      }));
    return { results, notices: [] };
  },
};

const FRESHNESS: Readonly<Record<Recency, string>> = {
  day: "pd",
  week: "pw",
  month: "pm",
  year: "py",
};

const brave: Backend = {
  name: "brave",
  nativeSite: true,
  nativeRecency: true,
  messagePaths: [["error", "detail"]],
  timeLimitMs: DEFAULT_TIMEOUT_MS,
  async search(input, scope) {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", withSite(input.query, input.site));
    url.searchParams.set("count", String(input.count));
    url.searchParams.set("text_decorations", "false");
    if (input.recency !== undefined) url.searchParams.set("freshness", FRESHNESS[input.recency]);
    const response = await send(scope, {
      url: url.href,
      method: "GET",
      accept: "application/json",
      headers: { "X-Subscription-Token": input.key ?? "" },
    });
    if (!isOk(response.status)) throw statusFailure(response, this.messagePaths, scope.key);
    const json = parseJson(response.text);
    if (!isRecord(json)) throw new BackendFailure("unparsable response: the body is not an object");
    if (!Object.hasOwn(json, "web")) return { results: [], notices: [] };
    const results = arrayOf(json.web, "results", "web.results")
      .filter(isRecord)
      .map((item) => ({
        title: text(item.title),
        url: text(item.url),
        snippet: text(item.description),
        html: true,
      }));
    return { results, notices: [] };
  },
};

const google: Backend = {
  name: "google",
  nativeSite: false,
  nativeRecency: false,
  messagePaths: [["error", "message"]],
  timeLimitMs: DEFAULT_TIMEOUT_MS,
  async search(input, scope) {
    const model = encodeURIComponent(input.googleModel ?? DEFAULT_GOOGLE_MODEL);
    const json = await postJson(
      this,
      scope,
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      { "x-goog-api-key": input.key ?? "" },
      {
        contents: [
          { parts: [{ text: `Search the web for: ${withSite(input.query, input.site)}` }] },
        ],
        tools: [{ google_search: {} }],
      },
    );
    const candidates = arrayOf(json, "candidates", "candidates");
    const first: unknown = candidates[0];
    const metadata = isRecord(first) ? first.groundingMetadata : undefined;
    const chunks = isRecord(metadata) ? metadata.groundingChunks : undefined;
    if (!Array.isArray(chunks)) return { results: [], notices: [] };
    const links = chunks
      .filter(isRecord)
      .map((chunk) => chunk.web)
      .filter(isRecord)
      .map((web) => ({ title: text(web.title), url: text(web.uri) }));
    return resolveRedirects(links, scope);
  },
};

function isRedirectLink(url: string): boolean {
  try {
    return new URL(url).hostname === REDIRECT_HOST;
  } catch {
    // Not a URL: specs/web-search.md#urls drops it later.
    return false;
  }
}

/** specs/web-search.md#google: redirect links replaced by their targets, all at once, each within 5 s. */
async function resolveRedirects(
  links: readonly { title: string; url: string }[],
  scope: CallScope,
): Promise<BackendAnswer> {
  const resolved = await Promise.all(
    links.map(async (link) =>
      isRedirectLink(link.url) ? { ...link, target: await resolveRedirect(link.url, scope) } : link,
    ),
  );
  let unresolved = 0;
  const results = resolved.map((link): RawResult => {
    if ("target" in link && link.target === undefined) unresolved += 1;
    const url = "target" in link && link.target !== undefined ? link.target : link.url;
    return { title: link.title, url, snippet: "", html: true };
  });
  const notices =
    unresolved === 0
      ? []
      : [
          `Google: ${unresolved} result links could not be resolved and point to Google's redirect service.`,
        ];
  return { results, notices };
}

async function resolveRedirect(url: string, scope: CallScope): Promise<string | undefined> {
  const limit = AbortSignal.timeout(REDIRECT_TIMEOUT_MS);
  const signal = scope.signal === undefined ? limit : AbortSignal.any([scope.signal, limit]);
  try {
    const response = await scope.fetch(url, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT },
      signal,
    });
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || location === null) return undefined;
    const target = new URL(location);
    return target.protocol === "http:" || target.protocol === "https:" ? target.href : undefined;
  } catch {
    if (scope.signal?.aborted === true) throw new Cancelled();
    // specs/web-search.md#google: an unresolved link is kept and counted in the notice.
    return undefined;
  }
}

const duckduckgo: Backend = {
  name: "duckduckgo",
  nativeSite: true,
  nativeRecency: false,
  messagePaths: [],
  timeLimitMs: DEFAULT_TIMEOUT_MS,
  async search(input, scope) {
    const response = await send(scope, {
      url: DUCKDUCKGO_URL,
      method: "POST",
      accept: "text/html",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ q: withSite(input.query, input.site) }).toString(),
    });
    if (!isOk(response.status)) throw statusFailure(response, this.messagePaths, scope.key);
    const { document } = parseHTML(response.text);
    if (
      response.status === 202 ||
      document.querySelector("#challenge-form, .anomaly-modal__box") !== null
    ) {
      throw new BackendFailure("bot check (rate limited)");
    }
    const results: RawResult[] = [];
    for (const element of document.querySelectorAll(".result")) {
      if (element.classList.contains("result--ad")) continue;
      const anchor = element.querySelector("a.result__a");
      if (anchor === null) continue;
      results.push({
        title: anchor.textContent ?? "",
        url: targetOf(anchor.getAttribute("href") ?? ""),
        snippet: element.querySelector(".result__snippet")?.textContent ?? "",
        html: false,
      });
    }
    if (results.length === 0 && document.querySelector('[class*="no-results"]') === null) {
      throw new BackendFailure("unparsable response: no result list");
    }
    return { results, notices: [] };
  },
};

/** specs/web-search.md#duckduckgo: the `uddg` target of a result link, else the resolved link. */
function targetOf(href: string): string {
  try {
    const link = new URL(href, DUCKDUCKGO_URL);
    return link.searchParams.get("uddg") ?? link.href;
  } catch {
    // specs/web-search.md#urls drops a result without a URL.
    return "";
  }
}

export const BACKENDS: Readonly<Record<BackendName, Backend>> = {
  custom,
  exa,
  perplexity,
  brave,
  google,
  duckduckgo,
};

/** Runs one backend call, mapping a stray exception to its failure (specs/web-search.md#requests). */
export async function callBackend(
  backend: Backend,
  input: SearchInput,
  scope: CallScope,
): Promise<BackendAnswer> {
  try {
    return await backend.search(input, scope);
  } catch (error) {
    throw requestError(scope, error);
  }
}
