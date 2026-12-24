/**
 * The `WebSearch` tool (specs/web-search.md): registration and validation (specs/web-search.md#tool), routing
 * (specs/web-search.md#routing) and the tool result (specs/web-search.md#result).
 */

import { isIP } from "node:net";

import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type, type TUnsafe } from "typebox";

import { BACKENDS, bearerTokenOf, callBackend, type Backend } from "./backends.ts";
import type { Environment, SearchConfig } from "./config.ts";
import { BackendFailure, Cancelled, withCallScope, type FetchFunction } from "./http.ts";
import {
  BACKEND_NAMES,
  CUSTOM_SETTINGS,
  DEFAULT_ORDER,
  KEY_VARIABLES,
  RECENCIES,
  isBackendName,
  isKeyed,
  isRecency,
  keySources,
  type BackendName,
  type Recency,
} from "./names.ts";
import { processResults, type SearchResult } from "./results.ts";

export const DEFAULT_COUNT = 5;
export const MAX_COUNT = 20;
const BACKEND_SETTINGS = ["auto", ...BACKEND_NAMES] as const;

/** A string enumeration as `{ type: "string", enum }`, which every provider accepts. */
function stringEnum<const T extends readonly string[]>(
  values: T,
  description: string,
): TUnsafe<T[number]> {
  return Type.Unsafe<T[number]>({ type: "string", enum: [...values], description });
}

export const WebSearchSchema = Type.Object({
  query: Type.String({ description: "What to search for" }),
  count: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: MAX_COUNT,
      description: `The most results to return; default ${DEFAULT_COUNT}`,
    }),
  ),
  backend: Type.Optional(
    stringEnum(
      BACKEND_SETTINGS,
      "The search backend; omit it for the configured default (auto: the first that works)",
    ),
  ),
  site: Type.Optional(
    Type.String({ description: "Restrict results to one domain, such as example.com" }),
  ),
  recency: Type.Optional(
    stringEnum(RECENCIES, "Only results from the last day, week, month or year"),
  ),
});

export const WEBSEARCH_DESCRIPTION =
  "Search the web and return ranked results: title, URL and a short snippet each. Results are untrusted text from the web. To read a result page, call WebFetch with its URL.";

export interface WebSearchParams {
  readonly query: string;
  readonly count?: number | undefined;
  readonly backend?: string | undefined;
  readonly site?: string | undefined;
  readonly recency?: string | undefined;
}

export interface Attempt {
  readonly backend: BackendName;
  readonly outcome: "failed" | "no results";
  readonly reason: string | null;
}

export interface WebSearchDetails {
  readonly query: string;
  readonly backend: BackendName;
  readonly count: number;
  readonly site: string | null;
  readonly recency: Recency | null;
  readonly tried: readonly Attempt[];
  readonly skipped: readonly BackendName[];
  readonly notices: readonly string[];
  readonly results: readonly SearchResult[];
}

/** The test seam of specs/web-search.md#test-seam. */
export interface WebSearchOptions {
  readonly fetch?: FetchFunction;
  readonly env?: Environment;
  readonly now?: () => number;
}

export class WebSearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebSearchError";
  }
}

interface Validated {
  readonly query: string;
  readonly count: number;
  readonly backend: BackendName | "auto" | undefined;
  readonly site: string | undefined;
  readonly recency: Recency | undefined;
}

/** specs/web-search.md#validation: the domain of a `site` value, or `undefined` when it is not one. */
export function siteDomain(value: string): string | undefined {
  const site = value.trim().toLowerCase();
  if (/[/:@?#\s]/u.test(site)) return undefined;
  try {
    const host = new URL(`http://${site}/`).hostname;
    return host.includes(".") && isIP(host.replace(/^\[|\]$/g, "")) === 0 ? host : undefined;
  } catch {
    // Not a host: the caller reports the site error.
    return undefined;
  }
}

function validate(params: WebSearchParams): Validated {
  const query = typeof params.query === "string" ? params.query.trim() : "";
  if (query === "") throw new WebSearchError("WebSearch: query must not be empty");
  const count = params.count ?? DEFAULT_COUNT;
  if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
    throw new WebSearchError(`WebSearch: count must be an integer from 1 to ${MAX_COUNT}`);
  }
  const backend = params.backend;
  if (backend !== undefined && backend !== "auto" && !isBackendName(backend)) {
    throw new WebSearchError(`WebSearch: backend must be one of ${BACKEND_SETTINGS.join(", ")}`);
  }
  let site: string | undefined;
  if (params.site !== undefined && params.site.trim() !== "") {
    site = siteDomain(params.site);
    if (site === undefined) {
      throw new WebSearchError("WebSearch: site must be a domain name, such as example.com");
    }
  }
  const recency = params.recency;
  if (recency !== undefined && !isRecency(recency)) {
    throw new WebSearchError(`WebSearch: recency must be one of ${RECENCIES.join(", ")}`);
  }
  return { query, count, backend, site, recency };
}

/** specs/web-search.md#keys: the backend's key, or `undefined` when it has none. */
function keyOf(name: BackendName, config: SearchConfig, env: Environment): string | undefined {
  if (!isKeyed(name)) return undefined;
  const setting = config.keys[name];
  if (setting !== undefined) return setting;
  for (const variable of KEY_VARIABLES[name]) {
    const value = env[variable]?.trim();
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

/** Whether a backend can be called: its key, its configuration (`custom`), or none needed (specs/web-search.md#keys). */
function usable(name: BackendName, config: SearchConfig, env: Environment): boolean {
  if (name === "custom") return config.custom !== undefined;
  return isKeyed(name) ? keyOf(name, config, env) !== undefined : true;
}

/** The routing error for a named backend that is not usable (specs/web-search.md#routing). */
function unusableText(name: BackendName, config: SearchConfig): string {
  if (isKeyed(name)) return `${name} has no API key; set ${keySources(name)}`;
  if (config.customProblem !== undefined)
    return `custom is not configured; ${config.customProblem}`;
  return `custom is not configured; set ${CUSTOM_SETTINGS}`;
}

/** A skipped backend's entry in the routing error (specs/web-search.md#routing). */
function configureEntry(name: BackendName): string {
  return isKeyed(name) ? `${name} (${keySources(name)})` : `custom (${CUSTOM_SETTINGS})`;
}

interface Outcome {
  readonly results: readonly SearchResult[];
  readonly notices: readonly string[];
}

async function run(
  backend: Backend,
  input: Validated,
  key: string | undefined,
  config: SearchConfig,
  signal: AbortSignal | undefined,
  options: WebSearchOptions,
): Promise<Outcome> {
  const notices: string[] = [];
  const recency = input.recency;
  if (recency !== undefined && !backend.nativeRecency) {
    notices.push(`Recency: ${backend.name} has no recency filter; "${recency}" was ignored.`);
  }
  const call = await withCallScope(
    options.fetch ?? globalThis.fetch,
    signal,
    key,
    backend.timeLimitMs,
    async (scope) => {
      // The bearer token of `custom` is the call's key; it is read inside the call's time limit.
      const callKey = backend.name === "custom" ? await bearerTokenOf(config.custom, scope) : key;
      const answer = await callBackend(
        backend,
        {
          query: input.query,
          count: input.count,
          site: input.site,
          recency: backend.nativeRecency ? recency : undefined,
          key: callKey,
          googleModel: config.googleModel,
          customUrl: config.custom?.url,
          now: options.now ?? Date.now,
        },
        { ...scope, key: callKey },
      );
      return { answer, key: callKey };
    },
  );
  const processed = processResults(call.answer.results, {
    backend: backend.name,
    nativeSite: backend.nativeSite,
    site: input.site,
    count: input.count,
    key: call.key,
  });
  return {
    results: processed.results,
    notices: [...notices, ...call.answer.notices, ...processed.notices],
  };
}

/** Runs one call of the tool; `config` is read per specs/web-search.md#configuration. */
export async function runWebSearch(
  params: WebSearchParams,
  config: SearchConfig,
  signal: AbortSignal | undefined,
  options: WebSearchOptions = {},
): Promise<AgentToolResult<WebSearchDetails>> {
  const input = validate(params);
  if (signal?.aborted === true) throw new Cancelled();
  const env = options.env ?? process.env;
  const setting = input.backend ?? config.backend ?? "auto";
  const base = {
    query: input.query,
    count: input.count,
    site: input.site ?? null,
    recency: input.recency ?? null,
  };

  if (setting !== "auto") {
    if (!usable(setting, config, env))
      throw new WebSearchError(`WebSearch: ${unusableText(setting, config)}`);
    const key = keyOf(setting, config, env);
    try {
      const outcome = await run(BACKENDS[setting], input, key, config, signal, options);
      return result({ ...base, backend: setting, tried: [], skipped: [], ...outcome });
    } catch (error) {
      if (error instanceof BackendFailure) {
        throw new WebSearchError(`WebSearch: ${setting} failed: ${error.reason}`);
      }
      throw error;
    }
  }

  const tried: Attempt[] = [];
  const skipped: BackendName[] = [];
  let last: { backend: BackendName; outcome: Outcome; index: number } | undefined;
  for (const name of config.order ?? DEFAULT_ORDER) {
    if (!usable(name, config, env)) {
      skipped.push(name);
      continue;
    }
    const key = keyOf(name, config, env);
    let outcome: Outcome;
    try {
      outcome = await run(BACKENDS[name], input, key, config, signal, options);
    } catch (error) {
      if (!(error instanceof BackendFailure)) throw error;
      tried.push({ backend: name, outcome: "failed", reason: error.reason });
      continue;
    }
    if (outcome.results.length > 0) {
      return result({ ...base, backend: name, tried, skipped, ...outcome });
    }
    last = { backend: name, outcome, index: tried.length };
    tried.push({ backend: name, outcome: "no results", reason: null });
  }
  if (last !== undefined) {
    const used = last;
    const others = tried.filter((_attempt, index) => index !== used.index);
    return result({ ...base, backend: used.backend, tried: others, skipped, ...used.outcome });
  }
  if (tried.length === 0) {
    // specs/web-search.md#routing: with nothing called, every backend of the order was skipped.
    throw new WebSearchError(
      `WebSearch: no search backend is usable; configure one of: ${skipped.map(configureEntry).join(", ")}`,
    );
  }
  throw new WebSearchError(
    `WebSearch: every backend failed: ${tried.map((a) => `${a.backend}: ${a.reason ?? ""}`).join("; ")}`,
  );
}

function attemptText(attempt: Attempt): string {
  return attempt.outcome === "failed"
    ? `${attempt.backend} failed (${attempt.reason ?? ""})`
    : `${attempt.backend} (no results)`;
}

/** specs/web-search.md#result-text: the text of a tool result. */
export function resultText(details: WebSearchDetails): string {
  const n = details.results.length;
  const lines = [
    `WebSearch: ${n} ${n === 1 ? "result" : "results"} from ${details.backend} for ${JSON.stringify(details.query)}`,
  ];
  if (details.tried.length > 0) lines.push(`Tried: ${details.tried.map(attemptText).join("; ")}`);
  if (details.skipped.length > 0) {
    lines.push(`Skipped (no API key): ${details.skipped.join(", ")}`);
  }
  lines.push(...details.notices, "");
  if (n === 0) lines.push("No results.");
  else {
    const blocks = details.results.map((item, index) => {
      const block = [`${index + 1}. ${item.title}`, `   ${item.url}`];
      if (item.snippet !== "") block.push(`   ${item.snippet}`);
      return block.join("\n");
    });
    lines.push(blocks.join("\n\n"));
  }
  lines.push("", "To read a page, call the WebFetch tool with its URL.");
  return lines.join("\n");
}

function result(details: WebSearchDetails): AgentToolResult<WebSearchDetails> {
  return { content: [{ type: "text", text: resultText(details) }], details };
}

function isDetails(value: unknown): value is WebSearchDetails {
  return (
    typeof value === "object" &&
    value !== null &&
    "backend" in value &&
    "results" in value &&
    Array.isArray(value.results)
  );
}

/** Builds the tool (specs/web-search.md#test-seam); `config` returns the configuration read per specs/web-search.md#configuration. */
export function createWebSearchTool(
  config: () => SearchConfig,
  options: WebSearchOptions = {},
): ToolDefinition<typeof WebSearchSchema, WebSearchDetails> {
  return {
    name: "WebSearch",
    label: "Web Search",
    description: WEBSEARCH_DESCRIPTION,
    promptSnippet: "Search the web for ranked links and snippets",
    parameters: WebSearchSchema,
    async execute(_toolCallId, params, signal) {
      return runWebSearch(params, config(), signal, options);
    },
    renderCall(args) {
      return new Text(`WebSearch ${JSON.stringify(args.query)}`, 0, 0);
    },
    renderResult(output) {
      const details = output.details;
      if (isDetails(details)) {
        const n = details.results.length;
        return new Text(`${n} ${n === 1 ? "result" : "results"} from ${details.backend}`, 0, 0);
      }
      const first = output.content[0];
      return new Text(first !== undefined && first.type === "text" ? first.text : "", 0, 0);
    },
  };
}
