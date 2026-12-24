/** specs/web-search.md#validation, specs/web-search.md#keys, specs/web-search.md#site and specs/web-search.md#order-and-count: parameters, site and recency. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BRAVE_URL,
  DUCKDUCKGO_URL,
  GEMINI_URL,
  PERPLEXITY_URL,
  call,
  fakeFetch,
  json,
  results,
} from "./helpers.ts";

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  assert.fail("expected a tool error");
}

test("2.2 each parameter check is a tool error before any request", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ query: "  " }, "WebSearch: query must not be empty"],
    [{ query: "q", count: 0 }, "WebSearch: count must be an integer from 1 to 20"],
    [{ query: "q", count: 21 }, "WebSearch: count must be an integer from 1 to 20"],
    [{ query: "q", count: 2.5 }, "WebSearch: count must be an integer from 1 to 20"],
    [
      { query: "q", backend: "bing" },
      "WebSearch: backend must be one of auto, custom, exa, perplexity, brave, google, duckduckgo",
    ],
    [
      { query: "q", site: "https://example.com/" },
      "WebSearch: site must be a domain name, such as example.com",
    ],
    [
      { query: "q", site: "localhost" },
      "WebSearch: site must be a domain name, such as example.com",
    ],
    [
      { query: "q", site: "192.168.1.1" },
      "WebSearch: site must be a domain name, such as example.com",
    ],
    [{ query: "q", site: "a b.com" }, "WebSearch: site must be a domain name, such as example.com"],
    [{ query: "q", recency: "hour" }, "WebSearch: recency must be one of day, week, month, year"],
    [{ query: "", count: 0 }, "WebSearch: query must not be empty"],
  ];
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  for (const [params, message] of cases) {
    assert.equal(await failure(call(params as never, { fetch })), message, JSON.stringify(params));
  }
  assert.equal(requests.length, 0);
});

test("2.2 count defaults to 5 and bounds the results; 1 and 20 are accepted", async () => {
  const urls = Array.from({ length: 25 }, (_, i) => `https://a.example/${i}`);
  const { fetch, requests } = fakeFetch(results(urls));
  const env = { PERPLEXITY_API_KEY: "perplexity-key" };
  assert.equal(
    (await call({ query: "q", backend: "perplexity" }, { fetch, env })).details.results.length,
    5,
  );
  assert.equal(JSON.parse(requests[0]?.body ?? "").max_results, 5);
  assert.equal(
    (await call({ query: "q", backend: "perplexity", count: 1 }, { fetch, env })).details.results
      .length,
    1,
  );
  assert.equal(
    (await call({ query: "q", backend: "perplexity", count: 20 }, { fetch, env })).details.results
      .length,
    20,
  );
});

test("2.2 site is trimmed and lowercased, an internationalised name sent in ASCII; empty is absent", async () => {
  const { fetch, requests } = fakeFetch(results(["https://xn--bcher-kva.example/"]));
  const env = { PERPLEXITY_API_KEY: "perplexity-key" };
  const result = await call(
    { query: "q", backend: "perplexity", site: " Bücher.Example " },
    { fetch, env },
  );
  assert.deepEqual(JSON.parse(requests[0]?.body ?? "").search_domain_filter, [
    "xn--bcher-kva.example",
  ]);
  assert.equal(result.details.site, "xn--bcher-kva.example");
  const blank = await call({ query: "q", backend: "perplexity", site: " " }, { fetch, env });
  assert.equal(blank.details.site, null);
  assert.equal(JSON.parse(requests[1]?.body ?? "").search_domain_filter, undefined);
});

test("5.3 a subdomain is inside the site; a look-alike host is not", async () => {
  const { fetch } = fakeFetch(
    results(["https://docs.example.com/a", "https://example.com/b", "https://badexample.com/c"]),
  );
  const result = await call({ query: "q", backend: "duckduckgo", site: "example.com" }, { fetch });
  assert.deepEqual(
    result.details.results.map((r) => r.url),
    ["https://docs.example.com/a", "https://example.com/b"],
  );
  assert.deepEqual(result.details.notices, ["Site: dropped 1 results outside example.com."]);
});

test("5.3 google has no site filter: the site goes in the prompt and results are filtered, said so", async () => {
  const { fetch, requests } = fakeFetch({
    [GEMINI_URL]: () =>
      json({
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: "https://nodejs.org/api/fs.html", title: "nodejs.org" } },
                { web: { uri: "https://github.com/x", title: "github.com" } },
              ],
            },
          },
        ],
      }),
  });
  const result = await call(
    { query: "fs.watch", backend: "google", site: "nodejs.org" },
    { fetch, env: { GEMINI_API_KEY: "gemini-key" } },
  );
  assert.equal(
    JSON.parse(requests[0]?.body ?? "").contents[0].parts[0].text,
    "Search the web for: fs.watch site:nodejs.org",
  );
  assert.deepEqual(
    result.details.results.map((r) => r.url),
    ["https://nodejs.org/api/fs.html"],
  );
  assert.deepEqual(result.details.notices, [
    "Site: google cannot restrict a search to nodejs.org; its results were filtered afterwards, 1 dropped.",
  ]);
});

test("3.1 recency is sent natively where supported, else not sent and the result says so", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  const perplexity = await call(
    { query: "q", backend: "perplexity", recency: "day" },
    { fetch, env: { PERPLEXITY_API_KEY: "perplexity-key" } },
  );
  assert.equal(JSON.parse(requests[0]?.body ?? "").search_recency_filter, "day");
  assert.deepEqual(perplexity.details.notices, []);
  await call(
    { query: "q", backend: "brave", recency: "month" },
    { fetch, env: { BRAVE_API_KEY: "brave-key" } },
  );
  assert.equal(new URL(requests[1]?.url ?? "").searchParams.get("freshness"), "pm");
  assert.ok(requests[1]?.url.startsWith(BRAVE_URL));
  const ddg = await call({ query: "q", backend: "duckduckgo", recency: "week" }, { fetch });
  assert.ok(requests[2]?.url.startsWith(DUCKDUCKGO_URL));
  assert.deepEqual([...new URLSearchParams(requests[2]?.body).keys()], ["q"]);
  assert.deepEqual(ddg.details.notices, [
    'Recency: duckduckgo has no recency filter; "week" was ignored.',
  ]);
  assert.equal(ddg.details.recency, "week");
  assert.ok(requests.every((r) => !r.url.startsWith(PERPLEXITY_URL) || r.method === "POST"));
});
