/** specs/web-search.md#cleaning and specs/web-search.md#urls: untrusted text cleaned, URLs checked and deduplicated. */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DUCKDUCKGO_URL,
  EXA_URL,
  PERPLEXITY_URL,
  call,
  fakeFetch,
  html,
  json,
  textOf,
} from "./helpers.ts";

const ZERO_WIDTH = "\u200B\u200C\u200D\u2060\uFEFF";
const BIDI = "\u202A\u202B\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F";
const TAGS = "\u{E0049}\u{E004E}\u{E004A}";
const HIDDEN_CHARS = new RegExp(
  `[${ZERO_WIDTH}${BIDI}\u00AD\u{E0000}-\u{E007F}\u{FE00}-\u{FE0F}]`,
  "u",
);

function hide(word: string, between: string): string {
  return [...word].join(between);
}

async function perplexity(items: unknown[]) {
  const { fetch } = fakeFetch({ [PERPLEXITY_URL]: () => json({ id: "x", results: items }) });
  return call(
    { query: "q", backend: "perplexity", count: 20 },
    { fetch, env: { PERPLEXITY_API_KEY: "perplexity-key" } },
  );
}

test("5.1 zero-width, bidi and tag characters hiding INJECTION are removed from titles and snippets", async () => {
  const result = await perplexity([
    {
      title: `Title ${hide("INJECTION", ZERO_WIDTH)} here`,
      url: "https://a.example/",
      snippet: `Before ${BIDI}${hide("INJECTION", "\u202E")}${TAGS} after\u00AD\uFE0F`,
    },
  ]);
  const [first] = result.details.results;
  assert.equal(first?.title, "Title INJECTION here");
  assert.equal(first?.snippet, "Before INJECTION after");
  const text = textOf(result);
  assert.ok(text.includes("INJECTION"));
  assert.ok(!HIDDEN_CHARS.test(text), JSON.stringify(text));
  assert.ok(!HIDDEN_CHARS.test(JSON.stringify(result.details)));
});

test("5.1 C0 and C1 controls are removed except tab and line feed, which collapse to spaces", async () => {
  const result = await perplexity([
    {
      title: "A\u0000B\u001BC\u0085D\u009BE\rF",
      url: "https://a.example/",
      snippet: "one\ttwo\n\nthree\u2028four\u00A0five",
    },
  ]);
  assert.equal(result.details.results[0]?.title, "ABCDEF");
  assert.equal(result.details.results[0]?.snippet, "one two three four five");
});

test("5.1 HTML tags are stripped and character references decoded once; script text is removed", async () => {
  const result = await perplexity([
    {
      title: "<b>Bold</b> &amp; <i>more</i> &lt;tag&gt;",
      url: "https://a.example/",
      snippet:
        'Safe <img src=x onerror="alert(1)"><script>INJECTION()</script><style>p{}</style> text &amp;lt;b&amp;gt;',
    },
  ]);
  const [first] = result.details.results;
  assert.equal(first?.title, "Bold & more <tag>");
  assert.equal(first?.snippet, "Safe text &lt;b&gt;");
  assert.ok(!textOf(result).includes("INJECTION"));
});

test("5.1 an empty title becomes (untitled); a long snippet is cut at a word boundary with …", async () => {
  const words = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
  const longWord = "x".repeat(400);
  const result = await perplexity([
    { title: " <br> ", url: "https://a.example/1", snippet: words },
    { title: "t", url: "https://a.example/2", snippet: longWord },
    { title: "t", url: "https://a.example/3", snippet: `${"y".repeat(299)}😀z` },
  ]);
  const [one, two, three] = result.details.results;
  assert.equal(one?.title, "(untitled)");
  assert.ok(one !== undefined && one.snippet.length <= 301 && one.snippet.endsWith("…"));
  assert.ok(words.startsWith(one.snippet.slice(0, -1)) && !one.snippet.endsWith(" …"));
  assert.equal(words.charAt(one.snippet.length - 1), " ", "cut at a space");
  assert.equal(two?.snippet, `${"x".repeat(300)}…`);
  assert.equal(three?.snippet, `${"y".repeat(299)}…`, "a surrogate pair is not split");
});

test("5.2 results without an http or https URL are dropped and counted", async () => {
  const result = await perplexity([
    { title: "js", url: "javascript:alert(1)", snippet: "" },
    { title: "file", url: "file:///etc/passwd", snippet: "" },
    { title: "relative", url: "/path", snippet: "" },
    { title: "none", snippet: "" },
    { title: "ok", url: "HTTPS://A.Example/ok", snippet: "" },
  ]);
  assert.deepEqual(
    result.details.results.map((r) => r.url),
    ["https://a.example/ok"],
  );
  assert.deepEqual(result.details.notices, ["Dropped 4 results without an http or https URL."]);
  assert.match(
    textOf(result),
    /^WebSearch: 1 result from perplexity for "q"\nDropped 4 results without an http or https URL\.\n\n1\. ok\n {3}https:\/\/a\.example\/ok\n\n/,
  );
});

test("5.2 duplicates by URL without the fragment are dropped, the first kept", async () => {
  const result = await perplexity([
    { title: "first", url: "https://a.example/page#intro", snippet: "" },
    { title: "second", url: "https://a.example/page#usage", snippet: "" },
    { title: "third", url: "https://a.example/page", snippet: "" },
    { title: "other", url: "https://a.example/page?x=1", snippet: "" },
  ]);
  assert.deepEqual(
    result.details.results.map((r) => [r.title, r.url]),
    [
      ["first", "https://a.example/page#intro"],
      ["other", "https://a.example/page?x=1"],
    ],
  );
  assert.deepEqual(result.details.notices, ["Dropped 2 duplicate results."]);
});

test("5.1 DuckDuckGo text is cleaned too, and its non-http targets dropped", async () => {
  const { fetch } = fakeFetch({
    [DUCKDUCKGO_URL]: () =>
      html(
        `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://a.example/")}">${hide("INJECTION", "\u200B")}</a><a class="result__snippet">x\u202Ey</a></div>` +
          `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("javascript:alert(1)")}">bad</a></div>`,
      ),
  });
  const result = await call({ query: "q", backend: "duckduckgo" }, { fetch });
  assert.deepEqual(result.details.results, [
    { title: "INJECTION", url: "https://a.example/", snippet: "xy" },
  ]);
  assert.deepEqual(result.details.notices, ["Dropped 1 results without an http or https URL."]);
});

test("5.1 Exa highlights are joined and cleaned; non-string highlights ignored", async () => {
  const { fetch } = fakeFetch({
    [EXA_URL]: () =>
      json({
        results: [
          { title: 42, url: "https://a.example/", highlights: ["one", 7, "<b>two</b>"] },
          "junk",
        ],
      }),
  });
  const result = await call(
    { query: "q", backend: "exa" },
    { fetch, env: { EXA_API_KEY: "exa-key" } },
  );
  assert.deepEqual(result.details.results, [
    { title: "(untitled)", url: "https://a.example/", snippet: "one two" },
  ]);
});
