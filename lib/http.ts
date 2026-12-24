/**
 * Backend requests (specs/web-search.md#requests): the User-Agent, the time limit, the
 * cancellation, the body cap, and the failure reasons.
 */

import { readFileSync } from "node:fs";

import { cleanHtmlText, cleanLine } from "./text.ts";

export const DEFAULT_TIMEOUT_MS = 15_000;
export const CUSTOM_TIMEOUT_MS = 90_000;
export const MAX_BODY_BYTES = 2_097_152;
const MESSAGE_CHARS = 200;

export type FetchFunction = typeof globalThis.fetch;

/** A backend call that failed; `reason` is the text of specs/web-search.md#requests. */
export class BackendFailure extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "BackendFailure";
    this.reason = reason;
  }
}

/** The call's signal was aborted. */
export class Cancelled extends Error {
  constructor() {
    super("WebSearch: cancelled");
    this.name = "Cancelled";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function userAgent(): string {
  const pkg: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const version = isRecord(pkg) && typeof pkg.version === "string" ? pkg.version : "0.0.0";
  const homepage = isRecord(pkg) && typeof pkg.homepage === "string" ? pkg.homepage : "";
  return `pi-dent-web-search/${version} (+${homepage})`;
}

export const USER_AGENT = userAgent();

/** Replaces each occurrence of `key` by `[redacted]` (specs/web-search.md#keys). */
export function redact(text: string, key: string | undefined): string {
  return key === undefined || key === "" ? text : text.replaceAll(key, "[redacted]");
}

/** The time limit and cancellation of one backend call. */
export interface CallScope {
  readonly fetch: FetchFunction;
  /** The tool call's signal. */
  readonly signal: AbortSignal | undefined;
  /** Aborted when the call's time limit passes. */
  readonly deadline: AbortSignal;
  readonly limitMs: number;
  readonly key: string | undefined;
}

export interface HttpRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly accept: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface HttpResponse {
  readonly status: number;
  readonly text: string;
}

/** Runs `operation` under a fresh `limitMs` limit and the tool's signal. */
export async function withCallScope<T>(
  fetch: FetchFunction,
  signal: AbortSignal | undefined,
  key: string | undefined,
  limitMs: number,
  operation: (scope: CallScope) => Promise<T>,
): Promise<T> {
  if (signal?.aborted === true) throw new Cancelled();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limitMs);
  try {
    return await operation({ fetch, signal, deadline: controller.signal, limitMs, key });
  } finally {
    clearTimeout(timer);
  }
}

/** The error to throw for an exception during a request in `scope`. */
export function requestError(scope: CallScope, error: unknown): Error {
  if (error instanceof BackendFailure || error instanceof Cancelled) return error;
  if (scope.signal?.aborted === true) return new Cancelled();
  if (scope.deadline.aborted) {
    return new BackendFailure(`timed out after ${scope.limitMs / 1000} s`);
  }
  return new BackendFailure(`network error: ${redact(describe(error), scope.key)}`);
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause: unknown = error.cause;
  const detail = cause instanceof Error ? cause.message : undefined;
  return cleanLine(detail === undefined ? error.message : `${error.message} (${detail})`);
}

/** Aborts with the call's signal or its time limit, whichever comes first. */
export function combined(scope: CallScope): AbortSignal {
  return scope.signal === undefined
    ? scope.deadline
    : AbortSignal.any([scope.signal, scope.deadline]);
}

/** Sends `request` and reads its body up to the cap; non-2xx statuses are returned. */
export async function send(scope: CallScope, request: HttpRequest): Promise<HttpResponse> {
  try {
    const response = await scope.fetch(request.url, {
      method: request.method,
      headers: { "User-Agent": USER_AGENT, Accept: request.accept, ...request.headers },
      ...(request.body === undefined ? {} : { body: request.body }),
      signal: combined(scope),
    });
    return { status: response.status, text: await readCapped(response) };
  } catch (error) {
    throw requestError(scope, error);
  }
}

async function readCapped(response: Response): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new BackendFailure(`response exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Parses a JSON body, or fails as unparsable. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // specs/web-search.md#requests: a body that is not JSON is an unparsable response.
    throw new BackendFailure("unparsable response: the body is not JSON");
  }
}

/** The value at `path` in a JSON body, when it is a string. */
function stringAt(body: unknown, path: readonly string[]): string | undefined {
  let node = body;
  for (const key of path) {
    if (!isRecord(node)) return undefined;
    node = node[key];
  }
  return typeof node === "string" ? node : undefined;
}

/** specs/web-search.md#requests: the failure for a status outside 200–299, with the backend's message. */
export function statusFailure(
  response: HttpResponse,
  messagePaths: readonly (readonly string[])[],
  key: string | undefined,
): BackendFailure {
  let body: unknown;
  try {
    body = JSON.parse(response.text);
  } catch {
    // An error body that is not JSON has no message; the status alone is the reason.
    body = undefined;
  }
  const parts = messagePaths
    .map((path) => stringAt(body, path))
    .filter((part): part is string => part !== undefined && part !== "");
  const message = parts.length === 0 ? undefined : parts.join(": ");
  const head = response.status === 429 ? "HTTP 429 (rate limited)" : `HTTP ${response.status}`;
  const cleaned = message === undefined ? "" : redact(cleanHtmlText(message), key);
  if (cleaned === "") return new BackendFailure(head);
  const cut = cleaned.length > MESSAGE_CHARS ? `${cleaned.slice(0, MESSAGE_CHARS)}…` : cleaned;
  return new BackendFailure(`${head}: ${cut}`);
}

export function isOk(status: number): boolean {
  return status >= 200 && status <= 299;
}
