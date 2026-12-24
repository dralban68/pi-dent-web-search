/** specs/web-search.md#routing and specs/web-search.md#result-text: choosing backends, fallback and the text. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { loadSearchConfig, layerPaths } from "../lib/config.ts";
import {
  BRAVE_URL,
  DUCKDUCKGO_URL,
  EXA_URL,
  PERPLEXITY_URL,
  call,
  fakeFetch,
  html,
  json,
  results,
  textOf,
} from "./helpers.ts";

const CUSTOM_URL = "https://search.example/v1/search";
const CUSTOM = { url: CUSTOM_URL, token: "custom-token" };

const ALL_KEYS = {
  EXA_API_KEY: "exa-key",
  PERPLEXITY_API_KEY: "perplexity-key",
  BRAVE_API_KEY: "brave-key",
  GEMINI_API_KEY: "gemini-key",
};

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  assert.fail("expected a tool error");
}

test("4 auto calls the first backend of the default order that has a key", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  const result = await call({ query: "q" }, { fetch, env: ALL_KEYS });
  assert.equal(result.details.backend, "exa");
  assert.deepEqual(
    requests.map((r) => r.url),
    [EXA_URL],
  );
  assert.deepEqual(result.details.tried, []);
  assert.deepEqual(result.details.skipped, ["custom"]);
});

test("3.4 custom: auto calls custom first when it is configured", async () => {
  const { fetch, requests } = fakeFetch({
    ...results(["https://a.example/"]),
    [CUSTOM_URL]: () => json({ results: [{ title: "t", url: "https://c.example/" }] }),
  });
  const result = await call({ query: "q" }, { fetch, env: ALL_KEYS, config: { custom: CUSTOM } });
  assert.equal(result.details.backend, "custom");
  assert.deepEqual(
    requests.map((r) => r.url),
    [CUSTOM_URL],
  );
  assert.deepEqual(result.details.skipped, []);
});

test("3.4 custom: auto skips custom when only a baseUrl is set, and reports it", async () => {
  const config = loadSearchConfig({
    cwd: "/work",
    homeDir: "/home/u",
    env: {},
    readFile: (path) =>
      path === layerPaths("/work", "/home/u", {}).global
        ? '{ "webSearch": { "custom": { "baseUrl": "https://search.example/v1" } } }'
        : undefined,
  });
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  const result = await call({ query: "q" }, { fetch, env: ALL_KEYS, config });
  assert.equal(result.details.backend, "exa");
  assert.deepEqual(result.details.skipped, ["custom"]);
  assert.ok(requests.every((r) => r.url !== CUSTOM_URL));
  assert.equal(
    await failure(call({ query: "q", backend: "custom" }, { fetch, config })),
    "WebSearch: custom is not configured; set webSearch.custom.baseUrl and webSearch.custom.bearerToken or webSearch.custom.bearerTokenFile",
  );
});

const LAYERS = layerPaths("/work", "/home/u", {});
/** A baseUrl in the project layer, the bearer token in the global layer (specs/web-search.md#custom). */
const SPLIT = loadSearchConfig({
  cwd: "/work",
  homeDir: "/home/u",
  env: {},
  readFile: (path) =>
    path === LAYERS.global
      ? '{ "webSearch": { "custom": { "bearerToken": "custom-token" } } }'
      : path === LAYERS.project
        ? '{ "webSearch": { "custom": { "baseUrl": "https://search.example/v1" } } }'
        : undefined,
});
const SPLIT_PROBLEM = `webSearch.custom.baseUrl (${LAYERS.project}) and webSearch.custom.bearerToken (${LAYERS.global}) must be set in the same file`;

test("3.4 custom: a split configuration names the diagnostic when custom is named, sending no request", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  assert.equal(
    await failure(call({ query: "q", backend: "custom" }, { fetch, config: SPLIT })),
    `WebSearch: custom is not configured; ${SPLIT_PROBLEM}`,
  );
  assert.equal(requests.length, 0);
});

test("3.4 custom: auto skips a split custom, uses the next backend and sends nothing to its URL", async () => {
  const { fetch, requests } = fakeFetch({
    ...results(["https://a.example/"]),
    [CUSTOM_URL]: () => json({ results: [{ title: "t", url: "https://c.example/" }] }),
  });
  const result = await call({ query: "q" }, { fetch, env: ALL_KEYS, config: SPLIT });
  assert.equal(result.details.backend, "exa");
  assert.deepEqual(result.details.skipped, ["custom"]);
  assert.ok(requests.every((r) => !r.url.startsWith(CUSTOM_URL)));
});

test("3.4 custom: a failure falls back to the next backend and is reported in Tried", async () => {
  const { fetch } = fakeFetch({
    ...results(["https://a.example/"]),
    [CUSTOM_URL]: () => json({ error: { code: "E", message: "down" } }, 503),
  });
  const result = await call(
    { query: "q" },
    { fetch, env: { EXA_API_KEY: "exa-key" }, config: { custom: CUSTOM } },
  );
  assert.equal(result.details.backend, "exa");
  assert.deepEqual(result.details.tried, [
    { backend: "custom", outcome: "failed", reason: "HTTP 503: E: down" },
  ]);
});

test("4 a named custom backend that is not configured is a tool error naming its settings", async () => {
  assert.equal(
    await failure(call({ query: "q", backend: "custom" })),
    "WebSearch: custom is not configured; set webSearch.custom.baseUrl and webSearch.custom.bearerToken or webSearch.custom.bearerTokenFile",
  );
});

test("4 auto skips backends without a key and reports them; DuckDuckGo needs none", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  const result = await call({ query: "q" }, { fetch, env: { BRAVE_API_KEY: " " } });
  assert.equal(result.details.backend, "duckduckgo");
  assert.deepEqual(
    requests.map((r) => r.url),
    [DUCKDUCKGO_URL],
  );
  assert.deepEqual(result.details.skipped, ["custom", "exa", "perplexity", "brave", "google"]);
  assert.match(
    textOf(result),
    /\nSkipped \(no API key\): custom, exa, perplexity, brave, google\n/,
  );
});

test("4 webSearch.order sets the order auto goes through", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  const result = await call(
    { query: "q" },
    { fetch, env: ALL_KEYS, config: { order: ["brave", "exa"] } },
  );
  assert.equal(result.details.backend, "brave");
  assert.deepEqual(
    requests.map((r) => r.url.split("?")[0]),
    [BRAVE_URL],
  );
});

test("4 a failure, then no results, then a backend with results: each attempt reported", async () => {
  const { fetch } = fakeFetch({
    ...results(["https://win.example/page"]),
    [EXA_URL]: () => json({ error: "slow down" }, 429),
    [PERPLEXITY_URL]: () => json({ id: "x", results: [] }),
  });
  const result = await call(
    { query: "q" },
    { fetch, env: { EXA_API_KEY: "exa-key", PERPLEXITY_API_KEY: "perplexity-key" } },
  );
  assert.equal(result.details.backend, "duckduckgo");
  assert.deepEqual(result.details.tried, [
    { backend: "exa", outcome: "failed", reason: "HTTP 429 (rate limited): slow down" },
    { backend: "perplexity", outcome: "no results", reason: null },
  ]);
  assert.equal(
    textOf(result),
    [
      'WebSearch: 1 result from duckduckgo for "q"',
      "Tried: exa failed (HTTP 429 (rate limited): slow down); perplexity (no results)",
      "Skipped (no API key): custom, brave, google",
      "",
      "1. Result 1",
      "   https://win.example/page",
      "   s",
      "",
      "To read a page, call the WebFetch tool with its URL.",
    ].join("\n"),
  );
});

test("4 results outside the site count as no results, so auto goes on", async () => {
  const { fetch } = fakeFetch({
    ...results(["https://docs.example.org/x"]),
    [EXA_URL]: () => json({ results: [{ title: "t", url: "https://other.example/" }] }),
  });
  const result = await call(
    { query: "q", site: "example.org" },
    { fetch, env: { EXA_API_KEY: "exa-key" } },
  );
  assert.equal(result.details.backend, "duckduckgo");
  assert.deepEqual(result.details.tried, [{ backend: "exa", outcome: "no results", reason: null }]);
});

test("4 when no backend has results, the last that answered is used and the others listed", async () => {
  const { fetch } = fakeFetch({
    [EXA_URL]: () => json({ results: [] }),
    [DUCKDUCKGO_URL]: () => html("nothing", 500),
  });
  const result = await call({ query: "q" }, { fetch, env: { EXA_API_KEY: "exa-key" } });
  assert.equal(result.details.backend, "exa");
  assert.deepEqual(result.details.tried, [
    { backend: "duckduckgo", outcome: "failed", reason: "HTTP 500" },
  ]);
  assert.match(
    textOf(result),
    /\n\nNo results\.\n\nTo read a page, call the WebFetch tool with its URL\.$/,
  );
});

test("4 every called backend failing is a tool error listing each reason", async () => {
  const { fetch } = fakeFetch({
    [EXA_URL]: () => json({}, 503),
    [DUCKDUCKGO_URL]: () => html("<form id='challenge-form'></form>", 202),
  });
  assert.equal(
    await failure(call({ query: "q" }, { fetch, env: { EXA_API_KEY: "exa-key" } })),
    "WebSearch: every backend failed: exa: HTTP 503; duckduckgo: bot check (rate limited)",
  );
});

test("4 a backend named by the parameter has no fallback: its failure is a tool error", async () => {
  const { fetch, requests } = fakeFetch({
    ...results(["https://a.example/"]),
    [BRAVE_URL]: () => json({}, 500),
  });
  assert.equal(
    await failure(call({ query: "q", backend: "brave" }, { fetch, env: ALL_KEYS })),
    "WebSearch: brave failed: HTTP 500",
  );
  assert.equal(requests.length, 1);
});

test("4 webSearch.backend names the backend when the parameter is absent; the parameter wins", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  const viaSetting = await call(
    { query: "q" },
    { fetch, env: ALL_KEYS, config: { backend: "perplexity" } },
  );
  assert.equal(viaSetting.details.backend, "perplexity");
  const viaParameter = await call(
    { query: "q", backend: "auto" },
    { fetch, env: ALL_KEYS, config: { backend: "perplexity" } },
  );
  assert.equal(viaParameter.details.backend, "exa");
  assert.deepEqual(
    requests.map((r) => r.url),
    [PERPLEXITY_URL, EXA_URL],
  );
});

test("4 a named backend without a key is a tool error naming what to set", async () => {
  assert.equal(
    await failure(call({ query: "q", backend: "google" })),
    "WebSearch: google has no API key; set webSearch.google.apiKey or GEMINI_API_KEY or GOOGLE_API_KEY",
  );
  assert.equal(
    await failure(call({ query: "q" }, { config: { backend: "exa" } })),
    "WebSearch: exa has no API key; set webSearch.exa.apiKey or EXA_API_KEY",
  );
});

test("4 no usable backend is a tool error naming each backend's key sources", async () => {
  const { fetch, requests } = fakeFetch({});
  assert.equal(
    await failure(call({ query: "q" }, { fetch, config: { order: ["exa", "google"] } })),
    "WebSearch: no search backend is usable; configure one of: exa (webSearch.exa.apiKey or EXA_API_KEY), google (webSearch.google.apiKey or GEMINI_API_KEY or GOOGLE_API_KEY)",
  );
  assert.equal(
    await failure(call({ query: "q" }, { fetch, config: { order: ["custom"] } })),
    "WebSearch: no search backend is usable; configure one of: custom (webSearch.custom.baseUrl and webSearch.custom.bearerToken or webSearch.custom.bearerTokenFile)",
  );
  assert.equal(requests.length, 0);
});

test("6.2 details carry the same as the text", async () => {
  const { fetch } = fakeFetch(results(["https://a.example/", "https://b.example/"]));
  const result = await call(
    { query: " q ", count: 1, site: "a.example", recency: "day" },
    { fetch, env: { BRAVE_API_KEY: "brave-key" } },
  );
  assert.deepEqual(result.details, {
    query: "q",
    backend: "brave",
    count: 1,
    site: "a.example",
    recency: "day",
    tried: [],
    skipped: ["custom", "exa", "perplexity"],
    notices: ["Site: dropped 1 results outside a.example."],
    results: [{ title: "Result 1", url: "https://a.example/", snippet: "d" }],
  });
});
