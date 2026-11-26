/** specs/web-search.md#requests, specs/web-search.md#exa, specs/web-search.md#perplexity, specs/web-search.md#brave, specs/web-search.md#google and specs/web-search.md#duckduckgo: each backend's request, parsing and failures. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  BRAVE_URL,
  DUCKDUCKGO_URL,
  EXA_URL,
  GEMINI_URL,
  PERPLEXITY_URL,
  REDIRECT_URL,
  call,
  fakeFetch,
  fixture,
  html,
  json,
  textOf,
  type Recorded,
} from "./helpers.ts";

const KEY = "sk-test-0123456789abcdef";
const QUERY = "node.js fs.watch recursive";
const PKG = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"));
const UA = new RegExp(
  `^${`pi-dent-web-search/${PKG.version} (+${PKG.homepage})`.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`,
);

/** The key appears nowhere a model or user sees it. */
function assertKeyHidden(result: unknown, requests: readonly Recorded[]): void {
  assert.ok(!JSON.stringify(result).includes(KEY), "key in the result");
  for (const request of requests) assert.ok(!request.url.includes(KEY), `key in ${request.url}`);
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  assert.fail("expected a tool error");
}

test("3.3 exa: request shape, key in x-api-key, and the fixture parsed", async () => {
  const { fetch, requests } = fakeFetch({ [EXA_URL]: () => json(JSON.parse(fixture("exa.json"))) });
  const result = await call(
    { query: ` ${QUERY} `, count: 3, backend: "exa" },
    { fetch, env: { EXA_API_KEY: KEY } },
  );
  const [request] = requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, "https://api.exa.ai/search");
  assert.equal(request?.headers["x-api-key"], KEY);
  assert.equal(request?.headers["content-type"], "application/json");
  assert.equal(request?.headers.accept, "application/json");
  assert.match(request?.headers["user-agent"] ?? "", UA);
  assert.deepEqual(JSON.parse(request?.body ?? ""), {
    query: QUERY,
    type: "auto",
    numResults: 3,
    contents: { highlights: true },
  });
  assert.equal(result.details.backend, "exa");
  assert.deepEqual(
    result.details.results.map((r) => [r.title, r.url]),
    [
      ["File system | Node.js v26.3.0 Documentation", "https://nodejs.org/api/fs.html"],
      [
        "fs.watch recursive option on Linux · Issue #36005 · nodejs/node",
        "https://github.com/nodejs/node/issues/36005",
      ],
      [
        "Watch a folder for changes using node.js, and print file paths when they are changed",
        "https://stackoverflow.com/questions/13695046/watch-a-folder-for-changes-using-node-js",
      ],
    ],
  );
  const first = result.details.results[0]?.snippet ?? "";
  assert.ok(
    first.startsWith("fs.watch(filename[, options][, listener]) ... recursive Indicates"),
    first,
  );
  assert.ok(first.endsWith("…") && first.length <= 301, first);
  assertKeyHidden(result, requests);
});

test("3.3 exa: site and recency sent as includeDomains and startPublishedDate", async () => {
  const { fetch, requests } = fakeFetch({ [EXA_URL]: () => json(JSON.parse(fixture("exa.json"))) });
  await call(
    { query: QUERY, backend: "exa", site: "NodeJS.org", recency: "week" },
    { fetch, env: { EXA_API_KEY: KEY }, now: () => Date.parse("2026-11-26T12:00:00.000Z") },
  );
  const body = JSON.parse(requests[0]?.body ?? "");
  assert.deepEqual(body.includeDomains, ["nodejs.org"]);
  assert.equal(body.startPublishedDate, "2026-11-19T12:00:00.000Z");
});

test("3.4 perplexity: request shape, Bearer key, and the fixture parsed", async () => {
  const { fetch, requests } = fakeFetch({
    [PERPLEXITY_URL]: () => json(JSON.parse(fixture("perplexity.json"))),
  });
  const result = await call(
    { query: QUERY, count: 7, backend: "perplexity", site: "github.com", recency: "month" },
    { fetch, env: { PERPLEXITY_API_KEY: KEY } },
  );
  const [request] = requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, "https://api.perplexity.ai/search");
  assert.equal(request?.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(request?.body ?? ""), {
    query: QUERY,
    max_results: 7,
    search_domain_filter: ["github.com"],
    search_recency_filter: "month",
  });
  // The nodejs.org result is outside the site and dropped afterwards.
  assert.deepEqual(
    result.details.results.map((r) => r.url),
    ["https://github.com/nodejs/node/issues/36005", "https://github.com/paulmillr/chokidar"],
  );
  assert.equal(
    result.details.results[0]?.snippet,
    "fs.watch with `{ recursive: true }` throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM on Linux before v19.1.0. ... Landed in v19.1.0.",
  );
  assert.deepEqual(result.details.notices, ["Site: dropped 1 results outside github.com."]);
  assertKeyHidden(result, requests);
});

test("3.5 brave: GET with q, count, freshness, X-Subscription-Token, and the fixture parsed", async () => {
  const { fetch, requests } = fakeFetch({
    [BRAVE_URL]: () => json(JSON.parse(fixture("brave.json"))),
  });
  const result = await call(
    { query: QUERY, count: 2, backend: "brave", site: "nodejs.org", recency: "year" },
    { fetch, env: { BRAVE_API_KEY: KEY } },
  );
  const [request] = requests;
  assert.equal(request?.method, "GET");
  assert.equal(request?.headers["x-subscription-token"], KEY);
  const url = new URL(request?.url ?? "");
  assert.equal(url.origin + url.pathname, "https://api.search.brave.com/res/v1/web/search");
  assert.equal(url.searchParams.get("q"), `${QUERY} site:nodejs.org`);
  assert.equal(url.searchParams.get("count"), "2");
  assert.equal(url.searchParams.get("freshness"), "py");
  assert.equal(url.searchParams.get("text_decorations"), "false");
  assert.deepEqual(result.details.results, [
    {
      title: "File system | Node.js v26.3.0 Documentation",
      url: "https://nodejs.org/api/fs.html",
      snippet:
        "recursive <boolean> Indicates whether all subdirectories should be watched, or only the current directory. This applies when a directory is specified, and only on supported platforms (See caveats). Default: false.",
    },
  ]);
  assert.deepEqual(result.details.notices, ["Site: dropped 2 results outside nodejs.org."]);
  assertKeyHidden(result, requests);
});

test("3.5 brave: a body without web has no results", async () => {
  const { fetch } = fakeFetch({
    [BRAVE_URL]: () => json({ type: "search", query: { original: "x" } }),
  });
  const result = await call(
    { query: "x", backend: "brave" },
    { fetch, env: { BRAVE_API_KEY: KEY } },
  );
  assert.equal(result.details.results.length, 0);
  assert.match(textOf(result), /^WebSearch: 0 results from brave for "x"\n\nNo results\.\n/);
});

function geminiRoutes(locations: Record<string, string | null>) {
  return fakeFetch({
    [GEMINI_URL]: () => json(JSON.parse(fixture("gemini.json"))),
    [REDIRECT_URL]: (request) => {
      const location = locations[request.url];
      if (location === null || location === undefined) return new Response(null, { status: 404 });
      return new Response(null, { status: 302, headers: { location } });
    },
  });
}

test("3.6 google: generateContent with google_search, x-goog-api-key, redirect links resolved", async () => {
  const { fetch, requests } = geminiRoutes({
    [`${REDIRECT_URL}AUZIYQGk3fqT0aQ1`]:
      "https://nodejs.org/api/fs.html#fswatchfilename-options-listener",
    [`${REDIRECT_URL}AUZIYQHx9b2LmW7c`]: "https://github.com/nodejs/node/issues/36005",
    [`${REDIRECT_URL}AUZIYQEe5ZpR8sJd`]: "https://stackoverflow.com/questions/13695046",
  });
  const result = await call(
    { query: QUERY, backend: "google" },
    { fetch, env: { GOOGLE_API_KEY: KEY } },
  );
  const [generate, ...heads] = requests;
  assert.equal(
    generate?.url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
  );
  assert.equal(generate?.method, "POST");
  assert.equal(generate?.headers["x-goog-api-key"], KEY);
  assert.deepEqual(JSON.parse(generate?.body ?? ""), {
    contents: [{ parts: [{ text: `Search the web for: ${QUERY}` }] }],
    tools: [{ google_search: {} }],
  });
  assert.equal(heads.length, 3);
  for (const head of heads) {
    assert.equal(head.method, "HEAD");
    assert.equal(head.headers["x-goog-api-key"], undefined);
    assert.match(head.headers["user-agent"] ?? "", UA);
  }
  assert.deepEqual(result.details.results, [
    {
      title: "nodejs.org",
      url: "https://nodejs.org/api/fs.html#fswatchfilename-options-listener",
      snippet: "",
    },
    { title: "github.com", url: "https://github.com/nodejs/node/issues/36005", snippet: "" },
    {
      title: "stackoverflow.com",
      url: "https://stackoverflow.com/questions/13695046",
      snippet: "",
    },
  ]);
  const text = textOf(result);
  assert.ok(!text.includes("accepts a `recursive` option"), "the model's answer is not used");
  assert.match(
    text,
    /\n1\. nodejs\.org\n {3}https:\/\/nodejs\.org\/api\/fs\.html#fswatchfilename-options-listener\n\n2\. /,
  );
  assertKeyHidden(result, requests);
});

test("3.6 google: an unresolved redirect link is kept with a notice; the model setting is used", async () => {
  const { fetch, requests } = geminiRoutes({
    [`${REDIRECT_URL}AUZIYQGk3fqT0aQ1`]: "https://nodejs.org/api/fs.html",
    [`${REDIRECT_URL}AUZIYQHx9b2LmW7c`]: null,
    [`${REDIRECT_URL}AUZIYQEe5ZpR8sJd`]: "ftp://example.com/file",
  });
  const result = await call(
    { query: QUERY, backend: "google", recency: "day" },
    { fetch, env: { GEMINI_API_KEY: KEY }, config: { googleModel: "gemini-4-hydrogen" } },
  );
  assert.ok(requests[0]?.url.includes("/models/gemini-4-hydrogen:generateContent"));
  assert.deepEqual(
    result.details.results.map((r) => r.url),
    [
      "https://nodejs.org/api/fs.html",
      `${REDIRECT_URL}AUZIYQHx9b2LmW7c`,
      `${REDIRECT_URL}AUZIYQEe5ZpR8sJd`,
    ],
  );
  assert.deepEqual(result.details.notices, [
    'Recency: google has no recency filter; "day" was ignored.',
    "Google: 2 result links could not be resolved and point to Google's redirect service.",
  ]);
});

test("3.6 google: GEMINI_API_KEY wins over GOOGLE_API_KEY, and a setting over both", async () => {
  const { fetch, requests } = geminiRoutes({});
  await call(
    { query: "q", backend: "google" },
    { fetch, env: { GEMINI_API_KEY: "g1", GOOGLE_API_KEY: "g2" } },
  );
  await call(
    { query: "q", backend: "google" },
    { fetch, env: { GEMINI_API_KEY: "g1" }, config: { keys: { google: "set" } } },
  );
  const keys = requests.filter((r) => r.method === "POST").map((r) => r.headers["x-goog-api-key"]);
  assert.deepEqual(keys, ["g1", "set"]);
});

test("3.7 duckduckgo: form POST with no key, ads skipped, uddg targets, the fixture parsed", async () => {
  const { fetch, requests } = fakeFetch({
    [DUCKDUCKGO_URL]: () => html(fixture("duckduckgo.html")),
  });
  const result = await call({ query: QUERY, backend: "duckduckgo", site: "github.com" }, { fetch });
  const [request] = requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, "https://html.duckduckgo.com/html/");
  assert.equal(request?.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(request?.headers.accept, "text/html");
  assert.equal(new URLSearchParams(request?.body).get("q"), `${QUERY} site:github.com`);
  assert.deepEqual(result.details.results, [
    {
      title: "fs.watch recursive option on Linux · Issue #36005 · nodejs/node",
      url: "https://github.com/nodejs/node/issues/36005",
      snippet:
        "fs.watch with { recursive: true } throws ERR_FEATURE_UNAVAILABLE_ON_PLATFORM on Linux before v19.1.0.",
    },
  ]);
  assert.deepEqual(result.details.notices, ["Site: dropped 2 results outside github.com."]);
});

test("3.7 duckduckgo: every result of the fixture in order, entities decoded", async () => {
  const { fetch } = fakeFetch({ [DUCKDUCKGO_URL]: () => html(fixture("duckduckgo.html")) });
  const result = await call({ query: QUERY, backend: "duckduckgo", count: 10 }, { fetch });
  assert.deepEqual(
    result.details.results.map((r) => r.url),
    [
      "https://nodejs.org/api/fs.html",
      "https://github.com/nodejs/node/issues/36005",
      "https://stackoverflow.com/questions/13695046/watch-a-folder-for-changes-using-node-js",
    ],
  );
  assert.ok(result.details.results[0]?.snippet.startsWith("recursive <boolean> Indicates"));
  assert.ok(result.details.results[2]?.snippet.startsWith("I'm trying to write a node.js script"));
});

test("3.7 duckduckgo: a bot check (202 or challenge page) fails as rate limited", async () => {
  const challenge =
    '<html><body><form id="challenge-form"><div class="anomaly-modal__box"></div></form></body></html>';
  for (const status of [202, 200]) {
    const { fetch } = fakeFetch({ [DUCKDUCKGO_URL]: () => html(challenge, status) });
    assert.equal(
      await failure(call({ query: "q", backend: "duckduckgo" }, { fetch })),
      "WebSearch: duckduckgo failed: bot check (rate limited)",
    );
  }
});

test("3.7 duckduckgo: a page without a result list is unparsable; a no-results page is empty", async () => {
  const { fetch } = fakeFetch({
    [DUCKDUCKGO_URL]: () => html("<html><body><p>Changed layout</p></body></html>"),
  });
  assert.equal(
    await failure(call({ query: "q", backend: "duckduckgo" }, { fetch })),
    "WebSearch: duckduckgo failed: unparsable response: no result list",
  );
  const empty = fakeFetch({
    [DUCKDUCKGO_URL]: () => html('<div id="links"><div class="no-results">No results.</div></div>'),
  });
  const result = await call({ query: "q", backend: "duckduckgo" }, { fetch: empty.fetch });
  assert.equal(result.details.results.length, 0);
});

const KEYED = [
  {
    backend: "exa",
    url: EXA_URL,
    env: "EXA_API_KEY",
    error: { requestId: "r", error: "Rate limit exceeded", tag: "RATE_LIMIT" },
  },
  {
    backend: "perplexity",
    url: PERPLEXITY_URL,
    env: "PERPLEXITY_API_KEY",
    error: { error: { message: "Rate limit exceeded", type: "rate_limit", code: 429 } },
  },
  {
    backend: "brave",
    url: BRAVE_URL,
    env: "BRAVE_API_KEY",
    error: {
      type: "ErrorResponse",
      error: { id: "x", status: 429, detail: "Rate limit exceeded", code: "RATE_LIMITED" },
    },
  },
  {
    backend: "google",
    url: GEMINI_URL,
    env: "GEMINI_API_KEY",
    error: { error: { code: 429, message: "Rate limit exceeded", status: "RESOURCE_EXHAUSTED" } },
  },
] as const;

for (const { backend, url, env, error } of KEYED) {
  test(`3.2 ${backend}: HTTP 429 fails as rate limited, with the backend's message`, async () => {
    const { fetch } = fakeFetch({ [url]: () => json(error, 429) });
    assert.equal(
      await failure(call({ query: "q", backend }, { fetch, env: { [env]: KEY } })),
      `WebSearch: ${backend} failed: HTTP 429 (rate limited): Rate limit exceeded`,
    );
  });

  test(`3.2 ${backend}: a body of the wrong shape or not JSON is unparsable`, async () => {
    for (const reply of [() => json(["unexpected"]), () => html("<html>oops</html>")]) {
      const { fetch } = fakeFetch({ [url]: reply });
      const message = await failure(call({ query: "q", backend }, { fetch, env: { [env]: KEY } }));
      assert.match(message, new RegExp(`^WebSearch: ${backend} failed: unparsable response: `));
    }
  });
}

test("3.2 duckduckgo: HTTP 429 fails as rate limited", async () => {
  const { fetch } = fakeFetch({ [DUCKDUCKGO_URL]: () => html("slow down", 429) });
  assert.equal(
    await failure(call({ query: "q", backend: "duckduckgo" }, { fetch })),
    "WebSearch: duckduckgo failed: HTTP 429 (rate limited)",
  );
});

test("3.1 a key echoed in an error message is redacted; long messages are cut", async () => {
  const { fetch } = fakeFetch({
    [EXA_URL]: () => json({ error: `API key ${KEY} is invalid ${"x".repeat(300)}` }, 401),
  });
  const message = await failure(
    call({ query: "q", backend: "exa" }, { fetch, env: { EXA_API_KEY: KEY } }),
  );
  assert.ok(!message.includes(KEY));
  assert.ok(
    message.startsWith("WebSearch: exa failed: HTTP 401: API key [redacted] is invalid xxx"),
  );
  assert.ok(message.endsWith("…"));
  assert.equal(message.length, "WebSearch: exa failed: HTTP 401: ".length + 201);
});

test("3.2 a network error and a body past 2097152 bytes fail with their reasons", async () => {
  const down = fakeFetch({});
  assert.match(
    await failure(call({ query: "q", backend: "duckduckgo" }, { fetch: down.fetch })),
    /^WebSearch: duckduckgo failed: network error: fetch failed/,
  );
  const big = fakeFetch({ [DUCKDUCKGO_URL]: () => html("x".repeat(2_097_153)) });
  assert.equal(
    await failure(call({ query: "q", backend: "duckduckgo" }, { fetch: big.fetch })),
    "WebSearch: duckduckgo failed: response exceeds 2097152 bytes",
  );
});

test("3.2 an aborted signal is the cancelled error, and no further backend is tried", async () => {
  const controller = new AbortController();
  const { fetch, requests } = fakeFetch({
    [EXA_URL]: () => {
      controller.abort();
      throw new DOMException("This operation was aborted", "AbortError");
    },
    [DUCKDUCKGO_URL]: () => html(fixture("duckduckgo.html")),
  });
  assert.equal(
    await failure(
      call({ query: "q" }, { fetch, env: { EXA_API_KEY: KEY }, signal: controller.signal }),
    ),
    "WebSearch: cancelled",
  );
  assert.equal(requests.length, 1);
});
