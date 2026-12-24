/** specs/web-search.md#requests, specs/web-search.md#custom, specs/web-search.md#exa, specs/web-search.md#perplexity, specs/web-search.md#brave, specs/web-search.md#google and specs/web-search.md#duckduckgo: each backend's request, parsing and failures. */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { layerPaths, loadSearchConfig, type SearchConfig } from "../lib/config.ts";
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
const CUSTOM_URL = "https://search.example/v1/search";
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

function customConfig(baseUrl: string): SearchConfig {
  const text = JSON.stringify({ webSearch: { custom: { baseUrl, bearerToken: KEY } } });
  return loadSearchConfig({
    cwd: "/work",
    homeDir: "/home/u",
    env: {},
    readFile: (path) => (path === layerPaths("/work", "/home/u", {}).global ? text : undefined),
  });
}

function silentFetch(): { fetch: typeof globalThis.fetch; asked: Promise<void> } {
  let ask: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    ask = resolve;
  });
  const fetch = (_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      ask();
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("This operation was aborted", "AbortError")),
      );
    });
  return { fetch: fetch as typeof globalThis.fetch, asked };
}

async function settledAfterTicks(
  promise: Promise<unknown>,
  mock: { tick(ms: number): void },
  ms: number,
): Promise<boolean> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  mock.tick(ms);
  await new Promise((resolve) => setImmediate(resolve));
  return settled;
}

test("3.4 custom: POST with the bearer token, Exa's body with no optional field, the fixture parsed", async () => {
  const { fetch, requests } = fakeFetch({
    [CUSTOM_URL]: () => json(JSON.parse(fixture("exa.json"))),
  });
  const result = await call(
    { query: ` ${QUERY} `, backend: "custom" },
    { fetch, config: { custom: { url: CUSTOM_URL, token: KEY } } },
  );
  const [request] = requests;
  assert.equal(request?.method, "POST");
  assert.equal(request?.url, CUSTOM_URL);
  assert.equal(request?.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request?.headers["content-type"], "application/json");
  assert.equal(request?.headers.accept, "application/json");
  assert.match(request?.headers["user-agent"] ?? "", UA);
  assert.deepEqual(JSON.parse(request?.body ?? ""), {
    query: QUERY,
    type: "auto",
    numResults: 5,
    contents: { highlights: true },
  });
  assert.equal(result.details.backend, "custom");
  assert.equal(result.details.results.length, 3);
  assertKeyHidden(result, requests);
});

test("3.4 custom: the URL is the base URL without trailing slashes, then /search", async () => {
  for (const [baseUrl, url] of [
    ["https://search.example/v1", CUSTOM_URL],
    ["https://search.example/v1/", CUSTOM_URL],
    ["https://search.example/v1//", CUSTOM_URL],
    ["https://search.example/", "https://search.example/search"],
  ] as const) {
    const { fetch, requests } = fakeFetch({ [url]: () => json({ results: [] }) });
    await call({ query: "q", backend: "custom" }, { fetch, config: customConfig(baseUrl) });
    assert.equal(requests[0]?.url, url);
  }
});

test("3.4 custom: site and recency sent as includeDomains and startPublishedDate; count 20", async () => {
  const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => json({ results: [] }) });
  await call(
    { query: QUERY, backend: "custom", count: 20, site: "NodeJS.org", recency: "week" },
    {
      fetch,
      config: { custom: { url: CUSTOM_URL, token: KEY } },
      now: () => Date.parse("2026-11-26T12:00:00.000Z"),
    },
  );
  assert.deepEqual(JSON.parse(requests[0]?.body ?? ""), {
    query: QUERY,
    type: "auto",
    numResults: 20,
    contents: { highlights: true },
    includeDomains: ["nodejs.org"],
    startPublishedDate: "2026-11-19T12:00:00.000Z",
  });
});

test("3.4 custom: the body reaches a loopback server whole, with Content-Length and no Transfer-Encoding", async (t) => {
  const received: { length: string | undefined; chunked: string | undefined; body: string }[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      received.push({
        length: request.headers["content-length"],
        chunked: request.headers["transfer-encoding"],
        body,
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ results: [] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(typeof address === "object" && address !== null);
  const origin = `http://127.0.0.1:${address.port}`;
  const forward = ((input: string | URL | Request, init?: RequestInit) =>
    globalThis.fetch(
      `${origin}${new URL(String(input)).pathname}`,
      init,
    )) as typeof globalThis.fetch;
  const query = "café 北京 🚀";
  await call(
    { query, backend: "custom" },
    { fetch: forward, config: { custom: { url: CUSTOM_URL, token: KEY } } },
  );
  const expected = JSON.stringify({
    query,
    type: "auto",
    numResults: 5,
    contents: { highlights: true },
  });
  assert.ok(Buffer.byteLength(expected) > expected.length);
  assert.equal(received.length, 1);
  assert.equal(received[0]?.length, String(Buffer.byteLength(expected)));
  assert.equal(received[0]?.chunked, undefined);
  assert.equal(received[0]?.body, expected);
});

test("3.4 custom: the snippet is the first non-empty of highlights, summary, text; no title gives untitled", async () => {
  const { fetch } = fakeFetch({
    [CUSTOM_URL]: () =>
      json({
        results: [
          { title: "A", url: "https://a.example/", highlights: ["one", 2, "two"], summary: "s" },
          { title: "B", url: "https://b.example/", highlights: [" "], summary: " ", text: "t" },
          { title: "C", url: "https://c.example/", summary: "sum", text: "t" },
          { url: "https://d.example/", text: "" },
          "not an object",
        ],
      }),
  });
  const result = await call(
    { query: "q", backend: "custom" },
    { fetch, config: { custom: { url: CUSTOM_URL, token: KEY } } },
  );
  assert.deepEqual(result.details.results, [
    { title: "A", url: "https://a.example/", snippet: "one two" },
    { title: "B", url: "https://b.example/", snippet: "t" },
    { title: "C", url: "https://c.example/", snippet: "sum" },
    { title: "(untitled)", url: "https://d.example/", snippet: "" },
  ]);
});

test("3.4 custom: a body of the wrong shape or not JSON is unparsable", async () => {
  for (const reply of [
    () => json({ error: "no results array" }),
    () => json(["unexpected"]),
    () => html("<html>oops</html>"),
  ]) {
    const { fetch } = fakeFetch({ [CUSTOM_URL]: reply });
    const message = await failure(
      call(
        { query: "q", backend: "custom" },
        { fetch, config: { custom: { url: CUSTOM_URL, token: KEY } } },
      ),
    );
    assert.match(message, /^WebSearch: custom failed: unparsable response: /);
  }
});

for (const status of [400, 401, 403, 429, 502, 503, 504]) {
  test(`3.4 custom: HTTP ${status} with a JSON error gives its code and message; HTML gives the status`, async () => {
    const head = status === 429 ? "HTTP 429 (rate limited)" : `HTTP ${status}`;
    const config = { custom: { url: CUSTOM_URL, token: KEY } };
    const withJson = fakeFetch({
      [CUSTOM_URL]: () => json({ error: { code: "E_CODE", message: "Bad request" } }, status),
    });
    assert.equal(
      await failure(call({ query: "q", backend: "custom" }, { fetch: withJson.fetch, config })),
      `WebSearch: custom failed: ${head}: E_CODE: Bad request`,
    );
    const withHtml = fakeFetch({ [CUSTOM_URL]: () => html("<html>gateway</html>", status) });
    assert.equal(
      await failure(call({ query: "q", backend: "custom" }, { fetch: withHtml.fetch, config })),
      `WebSearch: custom failed: ${head}`,
    );
  });
}

test("3.4 custom: a token echoed in an error message is redacted", async () => {
  const { fetch, requests } = fakeFetch({
    [CUSTOM_URL]: () => json({ error: { code: "AUTH", message: `token ${KEY} rejected` } }, 401),
  });
  const message = await failure(
    call(
      { query: "q", backend: "custom" },
      { fetch, config: { custom: { url: CUSTOM_URL, token: KEY } } },
    ),
  );
  assert.equal(message, "WebSearch: custom failed: HTTP 401: AUTH: token [redacted] rejected");
  assertKeyHidden(message, requests);
});

test("3.4 custom: the token file is read anew for each call; its new token is sent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
  try {
    const file = join(dir, "token");
    await writeFile(file, `${KEY}\n`);
    const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => json({ results: [] }) });
    const config = { custom: { url: CUSTOM_URL, tokenFile: file } };
    await call({ query: "q", backend: "custom" }, { fetch, config });
    await writeFile(file, "second-token_1\n");
    await call({ query: "q", backend: "custom" }, { fetch, config });
    assert.deepEqual(
      requests.map((r) => r.headers.authorization),
      [`Bearer ${KEY}`, "Bearer second-token_1"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("3.4 custom: a token file that cannot be read or holds no token fails before any request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
  try {
    const empty = join(dir, "empty");
    const multi = join(dir, "multi");
    await writeFile(empty, " \n");
    await writeFile(multi, `${KEY}\nfile-secret-line\n`);
    const cases: [string, string][] = [
      [
        join(dir, "missing"),
        "WebSearch: custom failed: cannot read webSearch.custom.bearerTokenFile: ENOENT",
      ],
      [
        empty,
        "WebSearch: custom failed: webSearch.custom.bearerTokenFile does not hold a bearer token",
      ],
      [
        multi,
        "WebSearch: custom failed: webSearch.custom.bearerTokenFile does not hold a bearer token",
      ],
    ];
    for (const [tokenFile, reason] of cases) {
      const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => json({ results: [] }) });
      const message = await failure(
        call(
          { query: "q", backend: "custom" },
          { fetch, config: { custom: { url: CUSTOM_URL, tokenFile } } },
        ),
      );
      assert.equal(message, reason);
      assert.ok(!message.includes("file-secret-line"));
      assert.equal(requests.length, 0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("3.4 custom: a token path that is a directory fails as not a regular file, with no request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
  try {
    const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => json({ results: [] }) });
    assert.equal(
      await failure(
        call(
          { query: "q", backend: "custom" },
          { fetch, config: { custom: { url: CUSTOM_URL, tokenFile: dir } } },
        ),
      ),
      "WebSearch: custom failed: webSearch.custom.bearerTokenFile is not a regular file",
    );
    assert.equal(requests.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "3.4 custom: a FIFO token path fails as not a regular file, with no request and no hang",
  { skip: process.platform === "win32" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
    try {
      const fifo = join(dir, "fifo");
      await promisify(execFile)("mkfifo", [fifo]);
      const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => json({ results: [] }) });
      assert.equal(
        await failure(
          call(
            { query: "q", backend: "custom" },
            { fetch, config: { custom: { url: CUSTOM_URL, tokenFile: fifo } } },
          ),
        ),
        "WebSearch: custom failed: webSearch.custom.bearerTokenFile is not a regular file",
      );
      assert.equal(requests.length, 0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("3.4 custom: a call aborted while its token file is read is cancelled, with no request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
  try {
    const tokenFile = join(dir, "token");
    await writeFile(tokenFile, `${KEY}\n`);
    const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => json({ results: [] }) });
    const controller = new AbortController();
    const pending = failure(
      call(
        { query: "q", backend: "custom" },
        { fetch, signal: controller.signal, config: { custom: { url: CUSTOM_URL, tokenFile } } },
      ),
    );
    controller.abort();
    assert.equal(await pending, "WebSearch: cancelled");
    assert.equal(requests.length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Results whose title, URL and snippet hold KEY, plain, split by tags, and split by zero-width characters. */
const KEYED_ITEMS = [
  { title: `Plain ${KEY}`, url: `https://plain.example/${KEY}`, snippet: `plain ${KEY}` },
  {
    title: `Tags ${KEY.slice(0, 10)}<b></b>${KEY.slice(10)}`,
    url: "https://tags.example/",
    snippet: `tags ${KEY.slice(0, 10)}<b></b>${KEY.slice(10)}`,
  },
  {
    title: `Zero ${KEY.slice(0, 12)}\u200B${KEY.slice(12)}`,
    url: "https://zero.example/",
    snippet: `zero ${KEY.slice(0, 12)}\u200B${KEY.slice(12)}`,
  },
];

const KEYED_EXPECTED = [
  {
    title: "Plain [redacted]",
    url: "https://plain.example/[redacted]",
    snippet: "plain [redacted]",
  },
  { title: "Tags [redacted]", url: "https://tags.example/", snippet: "tags [redacted]" },
  { title: "Zero [redacted]", url: "https://zero.example/", snippet: "zero [redacted]" },
];

/** The reply of each backend whose results carry `items`; `highlights` is the snippet of Exa-shaped bodies. */
function keyedReply(items: readonly { title: string; url: string; snippet: string }[]) {
  return json({
    results: items.map(({ title, url, snippet }) => ({ title, url, highlights: [snippet] })),
  });
}

test("3.4 custom: a token in a title, URL or snippet is redacted, plain or split, from text and details", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
  try {
    const tokenFile = join(dir, "token");
    await writeFile(tokenFile, `${KEY}\n`);
    const { fetch, requests } = fakeFetch({ [CUSTOM_URL]: () => keyedReply(KEYED_ITEMS) });
    const result = await call(
      { query: "q", backend: "custom" },
      { fetch, config: { custom: { url: CUSTOM_URL, tokenFile } } },
    );
    assert.deepEqual(result.details.results, KEYED_EXPECTED);
    assert.ok(!textOf(result).includes(KEY));
    assertKeyHidden(result, requests);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("3.3 exa: a key in a title, URL or snippet is redacted, plain or split, from text and details", async () => {
  const { fetch, requests } = fakeFetch({ [EXA_URL]: () => keyedReply(KEYED_ITEMS) });
  const result = await call({ query: "q", backend: "exa" }, { fetch, env: { EXA_API_KEY: KEY } });
  assert.deepEqual(result.details.results, KEYED_EXPECTED);
  assert.ok(!textOf(result).includes(KEY));
  assertKeyHidden(result, requests);
});

for (const backend of ["custom", "exa"] as const) {
  test(`3.4 ${backend}: a key straddling the 300-character snippet cut leaves no part of it`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-token-"));
    try {
      const tokenFile = join(dir, "token");
      await writeFile(tokenFile, `${KEY}\n`);
      const snippet = `${"a".repeat(285)}${KEY}${"b".repeat(40)}`;
      const { fetch } = fakeFetch({
        [CUSTOM_URL]: () => keyedReply([{ title: "t", url: "https://a.example/", snippet }]),
        [EXA_URL]: () => keyedReply([{ title: "t", url: "https://a.example/", snippet }]),
      });
      const options =
        backend === "custom"
          ? { config: { custom: { url: CUSTOM_URL, tokenFile } } }
          : { env: { EXA_API_KEY: KEY } };
      const result = await call({ query: "q", backend }, { fetch, ...options });
      const cut = result.details.results[0]?.snippet ?? "";
      assert.ok(cut.length <= 301, cut);
      for (let length = 3; length <= KEY.length; length++) {
        assert.ok(!cut.includes(KEY.slice(0, length)), `a part of the key in ${cut}`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("3.4 custom: a call that does not answer holds the search for 90 s, then fails", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fetch, asked } = silentFetch();
  const pending = failure(
    call(
      { query: "q", backend: "custom" },
      { fetch, config: { custom: { url: CUSTOM_URL, token: KEY } } },
    ),
  );
  await asked;
  assert.equal(await settledAfterTicks(pending, t.mock.timers, 60_000), false);
  assert.equal(await settledAfterTicks(pending, t.mock.timers, 29_999), false);
  t.mock.timers.tick(1);
  assert.equal(await pending, "WebSearch: custom failed: timed out after 90 s");
});

test("3.2 duckduckgo: a call that does not answer fails after 15 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { fetch, asked } = silentFetch();
  const pending = failure(call({ query: "q", backend: "duckduckgo" }, { fetch }));
  await asked;
  assert.equal(await settledAfterTicks(pending, t.mock.timers, 14_999), false);
  t.mock.timers.tick(1);
  assert.equal(await pending, "WebSearch: duckduckgo failed: timed out after 15 s");
});

test("3.5 perplexity: request shape, Bearer key, and the fixture parsed", async () => {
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

test("3.6 brave: GET with q, count, freshness, X-Subscription-Token, and the fixture parsed", async () => {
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

test("3.6 brave: a body without web has no results", async () => {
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

test("3.7 google: generateContent with google_search, x-goog-api-key, redirect links resolved", async () => {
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

test("3.7 google: an unresolved redirect link is kept with a notice; the model setting is used", async () => {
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

test("3.7 google: GEMINI_API_KEY wins over GOOGLE_API_KEY, and a setting over both", async () => {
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

test("3.8 duckduckgo: form POST with no key, ads skipped, uddg targets, the fixture parsed", async () => {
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

test("3.8 duckduckgo: every result of the fixture in order, entities decoded", async () => {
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

test("3.8 duckduckgo: a bot check (202 or challenge page) fails as rate limited", async () => {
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

test("3.8 duckduckgo: a page without a result list is unparsable; a no-results page is empty", async () => {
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
