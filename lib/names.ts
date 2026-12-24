/** Backend names, key sources and recency windows (specs/web-search.md#keys and specs/web-search.md#configuration). */

export const BACKEND_NAMES = [
  "custom",
  "exa",
  "perplexity",
  "brave",
  "google",
  "duckduckgo",
] as const;
export type BackendName = (typeof BACKEND_NAMES)[number];
export type BackendSetting = BackendName | "auto";

export const KEYED_BACKENDS = ["exa", "perplexity", "brave", "google"] as const;
export type KeyedBackend = (typeof KEYED_BACKENDS)[number];

export const DEFAULT_ORDER: readonly BackendName[] = BACKEND_NAMES;

export const RECENCIES = ["day", "week", "month", "year"] as const;
export type Recency = (typeof RECENCIES)[number];

export const RECENCY_DAYS: Readonly<Record<Recency, number>> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

export const DAY_MS = 86_400_000;

/** The settings `custom` is configured by (specs/web-search.md#custom). */
export const CUSTOM_SETTINGS =
  "webSearch.custom.baseUrl and webSearch.custom.bearerToken or webSearch.custom.bearerTokenFile";

/** specs/web-search.md#custom: a bearer token, before trimming. */
const BEARER_TOKEN = /^[A-Za-z0-9\-._~+/]+=*$/;

export function isBearerToken(value: string): boolean {
  return BEARER_TOKEN.test(value);
}

/** The environment variables of each keyed backend, in order. */
export const KEY_VARIABLES: Readonly<Record<KeyedBackend, readonly string[]>> = {
  exa: ["EXA_API_KEY"],
  perplexity: ["PERPLEXITY_API_KEY"],
  brave: ["BRAVE_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
};

export function isBackendName(value: unknown): value is BackendName {
  return typeof value === "string" && BACKEND_NAMES.some((name) => name === value);
}

export function isKeyed(name: BackendName): name is KeyedBackend {
  return KEYED_BACKENDS.some((keyed) => keyed === name);
}

export function isRecency(value: unknown): value is Recency {
  return typeof value === "string" && RECENCIES.some((recency) => recency === value);
}

/** `<key setting> or <variables>`, as the routing errors name what to configure (specs/web-search.md#routing). */
export function keySources(name: KeyedBackend): string {
  return [`webSearch.${name}.apiKey`, ...KEY_VARIABLES[name]].join(" or ");
}
