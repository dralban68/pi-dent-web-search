/**
 * The configuration of pi-dent-web-search (specs/web-search.md#configuration): the root key
 * `webSearch` of pi-dent's layered `pi-dent.conf`, read as pi-dent-agent
 * `specs/config-file.md`, Sections 1, 2, 3 and 7, specify. A layer whose read or parse fails is
 * dropped without a diagnostic from this extension: pi-dent reports it.
 *
 * The layer reader (parsing, substitution, merge, attribution) is copied from pi-dent-web-fetch
 * `lib/config.ts`, MIT licensed, same copyright holder.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseTree, type Node, type ParseError } from "jsonc-parser";

import {
  BACKEND_NAMES,
  KEYED_BACKENDS,
  isBackendName,
  isBearerToken,
  type BackendName,
  type BackendSetting,
  type KeyedBackend,
} from "./names.ts";

const ROOT_KEY = "webSearch";
const ROOT_KEYS: readonly string[] = ["backend", "order", "custom", ...KEYED_BACKENDS];
const CUSTOM_KEYS: readonly string[] = ["baseUrl", "bearerToken", "bearerTokenFile"];

/** `webSearch.custom` when fully configured; `url` is the request URL (specs/web-search.md#custom). */
export type CustomSetting = { readonly url: string } & (
  | { readonly token: string }
  | { readonly tokenFile: string }
);

export type Environment = Readonly<Record<string, string | undefined>>;

export interface ConfigLayer {
  readonly path: string;
  readonly root: Readonly<Record<string, unknown>>;
}

export interface SearchConfig {
  readonly backend?: BackendSetting;
  readonly order?: readonly BackendName[];
  /** `webSearch.<backend>.apiKey`, trimmed. */
  readonly keys: Readonly<Partial<Record<KeyedBackend, string>>>;
  readonly googleModel?: string;
  readonly custom?: CustomSetting;
  /** The diagnostic of a split `custom`, which stays unset (specs/web-search.md#configuration). */
  readonly customProblem?: string;
  /** Each is reported as `pi-dent-web-search: <message>`. */
  readonly diagnostics: readonly string[];
}

export interface ConfigDependencies {
  readonly cwd: string;
  readonly homeDir?: string;
  readonly env?: Environment;
  /** The file's text, or `undefined` when it is missing or cannot be read. */
  readonly readFile?: (path: string) => string | undefined;
}

export function layerPaths(
  cwd: string,
  homeDir: string,
  env: Environment,
): { global: string; project: string } {
  const stateDir = env.PI_DENT_DIR;
  return {
    // specs/web-search.md#configuration: PI_DENT_DIR unless unset or blank.
    global: join(
      stateDir !== undefined && stateDir.trim() !== ""
        ? resolve(stateDir)
        : join(homeDir, ".pi", "pi-dent"),
      "pi-dent.conf",
    ),
    project: join(cwd, ".pi", "pi-dent", "pi-dent.conf"),
  };
}

const ABSENT = Symbol("absent");
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sets `key` as an own data property, so that `__proto__` stays a key. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function expansion(token: string, cwd: string, env: Environment): string | undefined {
  if (token === "project.root") return cwd;
  if (!token.startsWith("env.")) return undefined;
  const name = token.slice("env.".length);
  return ENV_NAME.test(name) ? env[name] : undefined;
}

/** config-file.md, Section 7: placeholders expanded, or `ABSENT` when one is invalid. */
function substituteString(value: string, cwd: string, env: Environment): string | typeof ABSENT {
  let out = "";
  let index = 0;
  while (index < value.length) {
    if (value.startsWith("$$", index)) {
      out += "$";
      index += 2;
    } else if (value.startsWith("${", index)) {
      const end = value.indexOf("}", index + 2);
      if (end === -1) return ABSENT;
      const replacement = expansion(value.slice(index + 2, end), cwd, env);
      if (replacement === undefined) return ABSENT;
      out += replacement;
      index = end + 1;
    } else {
      out += value.charAt(index);
      index += 1;
    }
  }
  return out;
}

function substitute(value: unknown, cwd: string, env: Environment): unknown {
  if (typeof value === "string") return substituteString(value, cwd, env);
  if (Array.isArray(value)) {
    return value.map((v) => substitute(v, cwd, env)).filter((v) => v !== ABSENT);
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const replaced = substitute(child, cwd, env);
      if (replaced !== ABSENT) setOwn(out, key, replaced);
    }
    return out;
  }
  return value;
}

function nodeValue(node: Node): unknown {
  if (node.type === "object") {
    const out: Record<string, unknown> = {};
    for (const property of node.children ?? []) {
      const [keyNode, valueNode] = property.children ?? [];
      if (keyNode === undefined || valueNode === undefined) continue;
      setOwn(out, String(keyNode.value), nodeValue(valueNode));
    }
    return out;
  }
  if (node.type === "array") return (node.children ?? []).map((child) => nodeValue(child));
  return node.value;
}

/** A layer of a file's text, or `undefined` when config-file.md, Section 2 drops it. */
export function parseLayer(
  path: string,
  text: string,
  cwd: string,
  env: Environment = {},
): ConfigLayer | undefined {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || tree === undefined || tree.type !== "object") return undefined;
  const substituted = substitute(nodeValue(tree), cwd, env);
  return isRecord(substituted) ? { path, root: substituted } : undefined;
}

function declares(root: Readonly<Record<string, unknown>>, path: readonly string[]): boolean {
  let node: unknown = root;
  for (const key of path) {
    if (!isRecord(node) || !Object.hasOwn(node, key)) return false;
    node = node[key];
  }
  return true;
}

function mergeValues(base: unknown, override: unknown): unknown {
  if (!isRecord(base) || !isRecord(override)) return override;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) setOwn(out, key, value);
  for (const [key, value] of Object.entries(override)) {
    setOwn(out, key, Object.hasOwn(base, key) ? mergeValues(base[key], value) : value);
  }
  return out;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The request URL of a `baseUrl` (specs/web-search.md#custom), or `undefined` when it is not such a URL. */
function requestUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  // specs/web-search.md#configuration: a bare trailing `?` or `#` counts as a query or fragment.
  if (text.includes("?") || text.includes("#")) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}/search`;
  } catch {
    return undefined;
  }
}

function bearerTokenText(value: unknown): string | undefined {
  const token = typeof value === "string" ? value.trim() : "";
  return isBearerToken(token) ? token : undefined;
}

function absolutePathText(value: unknown): string | undefined {
  const path = typeof value === "string" ? value.trim() : "";
  return isAbsolute(path) ? path : undefined;
}

function unknownKeys(object: Record<string, unknown>, known: readonly string[]): string[] {
  return Object.keys(object)
    .filter((key) => !known.includes(key))
    .toSorted();
}

/** The configuration from the parsed layers (config-file.md, Sections 3 and 4). */
export function resolveConfig(layers: {
  readonly global?: ConfigLayer | undefined;
  readonly project?: ConfigLayer | undefined;
}): SearchConfig {
  const ordered = [layers.global, layers.project].filter(
    (layer): layer is ConfigLayer => layer !== undefined,
  );
  const ownerOf = (...path: string[]): string =>
    [...ordered].toReversed().find((layer) => declares(layer.root, [ROOT_KEY, ...path]))?.path ??
    "";
  let merged: unknown;
  for (const layer of ordered) {
    if (declares(layer.root, [ROOT_KEY])) merged = mergeValues(merged, layer.root[ROOT_KEY]);
  }
  if (merged === undefined) return { keys: {}, diagnostics: [] };
  if (!isRecord(merged)) {
    return { keys: {}, diagnostics: [`${ownerOf()}: webSearch must be an object`] };
  }
  const settings = merged;
  const diagnostics: string[] = [];
  const report = (path: readonly string[], message: string): void => {
    diagnostics.push(`${ownerOf(...path)}: ${message}`);
  };
  /** Unknown keys, one diagnostic per owning file, the global layer's first. */
  const reportUnknown = (path: readonly string[], unknown: readonly string[]): void => {
    const object = [ROOT_KEY, ...path].join(".");
    for (const layer of ordered) {
      const owned = unknown.filter((key) => ownerOf(...path, key) === layer.path);
      if (owned.length > 0) {
        diagnostics.push(`${layer.path}: ${object} has unknown keys ${owned.join(", ")}`);
      }
    }
  };

  let backend: { backend?: BackendSetting } = {};
  if (Object.hasOwn(settings, "backend")) {
    const value = nonEmpty(settings.backend);
    if (value === "auto" || isBackendName(value)) backend = { backend: value };
    else {
      report(["backend"], `webSearch.backend must be one of auto, ${BACKEND_NAMES.join(", ")}`);
    }
  }

  let order: { order?: readonly BackendName[] } = {};
  if (Object.hasOwn(settings, "order")) {
    const value = settings.order;
    const names = Array.isArray(value) ? value.map((item) => nonEmpty(item)) : [];
    const valid =
      names.length > 0 &&
      names.every((name) => isBackendName(name)) &&
      new Set(names).size === names.length;
    if (valid) order = { order: names.filter((name) => isBackendName(name)) };
    else report(["order"], "webSearch.order must be a non-empty array of distinct backend names");
  }

  const keys: Partial<Record<KeyedBackend, string>> = {};
  let googleModel: { googleModel?: string } = {};
  for (const name of KEYED_BACKENDS) {
    if (!Object.hasOwn(settings, name)) continue;
    const object = settings[name];
    if (!isRecord(object)) {
      report([name], `webSearch.${name} must be an object`);
      continue;
    }
    const known = name === "google" ? ["apiKey", "model"] : ["apiKey"];
    if (Object.hasOwn(object, "apiKey")) {
      const key = nonEmpty(object.apiKey);
      if (key === undefined)
        report([name, "apiKey"], `webSearch.${name}.apiKey must be a non-empty string`);
      else keys[name] = key;
    }
    if (name === "google" && Object.hasOwn(object, "model")) {
      const model = nonEmpty(object.model);
      if (model === undefined)
        report([name, "model"], "webSearch.google.model must be a non-empty string");
      else googleModel = { googleModel: model };
    }
    reportUnknown([name], unknownKeys(object, known));
  }

  let custom: { custom?: CustomSetting } = {};
  let customProblem: { customProblem?: string } = {};
  /** specs/web-search.md#configuration: `baseUrl` and the token setting need the same owning file. */
  const splitProblem = (key: string): string | undefined => {
    const urlFile = ownerOf("custom", "baseUrl");
    const tokenFile = ownerOf("custom", key);
    return urlFile === tokenFile
      ? undefined
      : `webSearch.custom.baseUrl (${urlFile}) and webSearch.custom.${key} (${tokenFile}) must be set in the same file`;
  };
  if (Object.hasOwn(settings, "custom")) {
    const object = settings.custom;
    if (isRecord(object)) {
      const url = requestUrl(object.baseUrl);
      if (Object.hasOwn(object, "baseUrl") && url === undefined) {
        report(
          ["custom", "baseUrl"],
          "webSearch.custom.baseUrl must be an https URL without credentials, query or fragment",
        );
      }
      const token = bearerTokenText(object.bearerToken);
      if (Object.hasOwn(object, "bearerToken") && token === undefined) {
        report(["custom", "bearerToken"], "webSearch.custom.bearerToken must be a bearer token");
      }
      const tokenFile = absolutePathText(object.bearerTokenFile);
      if (Object.hasOwn(object, "bearerTokenFile") && tokenFile === undefined) {
        report(
          ["custom", "bearerTokenFile"],
          "webSearch.custom.bearerTokenFile must be an absolute path",
        );
      }
      if (token !== undefined && tokenFile !== undefined) {
        report(
          ["custom", "bearerToken"],
          "webSearch.custom must not set both bearerToken and bearerTokenFile",
        );
      } else if (url !== undefined && token !== undefined) {
        const problem = splitProblem("bearerToken");
        if (problem === undefined) custom = { custom: { url, token } };
        else customProblem = { customProblem: problem };
      } else if (url !== undefined && tokenFile !== undefined) {
        const problem = splitProblem("bearerTokenFile");
        if (problem === undefined) custom = { custom: { url, tokenFile } };
        else customProblem = { customProblem: problem };
      }
      if (customProblem.customProblem !== undefined) {
        // Why: the diagnostic has no `<file>: ` prefix and keeps this place in the order (specs/web-search.md#configuration).
        diagnostics.push(customProblem.customProblem);
      }
      reportUnknown(["custom"], unknownKeys(object, CUSTOM_KEYS));
    } else report(["custom"], "webSearch.custom must be an object");
  }

  reportUnknown([], unknownKeys(settings, ROOT_KEYS));
  return {
    ...backend,
    ...order,
    keys,
    ...googleModel,
    ...custom,
    ...customProblem,
    diagnostics,
  };
}

/** Both layers read, parsed and resolved; called once per extension instance (specs/web-search.md#configuration). */
export function loadSearchConfig(dependencies: ConfigDependencies): SearchConfig {
  const homeDir = dependencies.homeDir ?? homedir();
  const env = dependencies.env ?? process.env;
  const readFile = dependencies.readFile ?? readText;
  const paths = layerPaths(dependencies.cwd, homeDir, env);
  const layerOf = (path: string): ConfigLayer | undefined => {
    const text = readFile(path);
    return text === undefined ? undefined : parseLayer(path, text, dependencies.cwd, env);
  };
  return resolveConfig({ global: layerOf(paths.global), project: layerOf(paths.project) });
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // specs/web-search.md#configuration: a layer that cannot be read is dropped; pi-dent reports it.
    return undefined;
  }
}
