# Backend API facts

Non-normative. What [web-search.md, backends](../specs/web-search.md#backends) relies on for each backend, as read in each
provider's official documentation on 2026-11-26. The spec holds the rules; this note holds the
evidence. Recheck a backend here before changing its section.

## Custom

This is not a provider's documentation: it is the contract the endpoint configured as
`webSearch.custom` must meet, as [web-search.md, custom](../specs/web-search.md#custom) states it.

- Endpoint: `POST <baseUrl>/search`, after every trailing `/` of `baseUrl` is removed. `baseUrl` is
  an `https` URL without user name, password, query or fragment.
- Auth: header `Authorization: Bearer <token>`, where the token matches `[A-Za-z0-9-._~+/]+=*`.
  It comes from `bearerToken`, or from the file `bearerTokenFile` names, read anew for each call.
- Headers: `Content-Type: application/json`, `Accept: application/json`.
- Request body: the body of [Exa](#exa). It is sent whole, with `Content-Length` and without
  `Transfer-Encoding`.
- Response: a JSON object whose `results` is an array. Each object element gives a result with
  `title` and `url`. The snippet is the first of these not empty after trimming: the string
  elements of `highlights` joined by one space, `summary`, `text`.
- Errors: a status outside 200–299 with `{"error":{"code":…,"message":…}}` gives the code and the
  message, joined by `: `. Any other body gives the status alone.
- Time limit: 90 s per call.

## Google

- **Custom Search JSON API: not used.** Its overview says it "is closed to new customers", and
  existing customers "have until January 1, 2027 to transition". Google points site search to
  Vertex AI Search (up to 50 domains) and full web search to a contact form.
  [Custom Search JSON API overview](https://developers.google.com/custom-search/v1/overview).
- **Used instead: Gemini API grounding with Google Search** (Generate Content API).
  [Grounding with Google Search](https://ai.google.dev/gemini-api/docs/google-search?generate-content=true).
  - Endpoint: `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`.
  - Auth: header `x-goog-api-key: <key>` (the REST example uses `$GEMINI_API_KEY`).
  - Request: `{"contents":[{"parts":[{"text": …}]}],"tools":[{"google_search":{}}]}`. The model
    decides whether and what to search; there is no result count, site or date parameter.
  - Response: `candidates[].groundingMetadata` with `webSearchQueries`, `searchEntryPoint`,
    `groundingChunks` (`{"web":{"uri","title"}}`) and `groundingSupports` (segments of the
    model's answer). The documented example shows each `uri` as
    `https://vertexaisearch.cloud.google.com…` (a redirect link) and each `title` as the source's
    domain (`aljazeera.com`). There is no snippet: `groundingSupports` texts are the model's own
    answer, so the tool does not use them.
  - Models: `gemini-3.5-flash-lite` is listed as stable and supports grounding
    ([Models](https://ai.google.dev/gemini-api/docs/models)). Older models used
    `google_search_retrieval`; current ones use `google_search`.
  - Limits and errors: 1,500 grounded requests per day per project on Gemini 3 and newer (paid
    tier); billed per search query the model runs. `429 RESOURCE_EXHAUSTED` is the rate-limit
    error, `403 PERMISSION_DENIED` a refused key or project
    ([Troubleshooting](https://ai.google.dev/gemini-api/docs/troubleshooting)). The error body's
    message is `error.message`.
  - Redirect links: resolved with a `HEAD` request without following redirects, reading
    `Location`, as other clients of the API do; the documentation does not describe the redirect
    service, so this is an observed behaviour, not a documented one.

## Exa

[Search reference](https://docs.exa.ai/reference/search) (OpenAPI `exa-spec.yaml`, version 2.0.0).

- Endpoint: `POST https://api.exa.ai/search`.
- Auth: header `x-api-key: <key>` (or `Authorization: Bearer <key>`).
- Request: `query` (string, required), `type` (`auto` default), `numResults` (1 to 100, default
  10), `includeDomains` (hostnames, `host/path` prefixes or `*.host`), `startPublishedDate` (ISO
  8601 date-time), `contents.highlights` (`true` for default highlights).
- Response: `results[]` with `title`, `url`, `publishedDate`, `author`, `highlights` (array of
  strings) and, when asked for, `text` and `summary`.
- Errors: body `{"requestId","error","tag"}`; 400, 401, 402 (out of credits), 403, 429 ("A rate
  limit for this API key, team, or network was exceeded"), 500, 503.

## Perplexity

[Search the web](https://docs.perplexity.ai/api-reference/search-post): the Search API, which
"returns ranked results, not a generated answer"; chat completions are not used.

- Endpoint: `POST https://api.perplexity.ai/search`.
- Auth: header `Authorization: Bearer <key>`.
- Request: `query` (string, or up to 5), `max_results` (1 to 20 for `web`, default 10),
  `search_domain_filter` (up to 200 domains or URLs, `-` prefix excludes), `search_recency_filter`
  (`hour`, `day`, `week`, `month`, `year`).
- Response: `{"id","results":[{"title","url","snippet","date","last_updated"}]}`; `title`, `url`
  and `snippet` are required. The snippet is multi-line extracted page text, often Markdown.
- Errors: body `{"error":{"message","type","code"}}`; 400 (`invalid_request` …), 401
  (`invalid_api_key`), 429 (rate limit; not billed).

## Brave

[Web search reference](https://api-dashboard.search.brave.com/api-reference/web/search/get).

- Endpoint: `GET https://api.search.brave.com/res/v1/web/search`.
- Auth: header `X-Subscription-Token: <key>`.
- Request (query string): `q` (required, at most 600 characters and 75 words), `count` (1 to 20,
  default 20), `freshness` (`pd`, `pw`, `pm`, `py` or a date range), `text_decorations` (default
  `true`; `false` drops highlighting markers), `operators` (default `true`: `site:` and other
  operators in `q` apply; the response reports them in `query.search_operators.sites`).
- Response: `web.results[]` with `title`, `url`, `description`, `page_age`; `web` is absent when
  there are no web results.
- Errors: body `{"type","error":{"id","status","detail","code"}}`; 422, 429 (Too Many Requests).

## DuckDuckGo

There is no official search API. The tool uses the HTML-only results page, which needs no key.

- Endpoint: `POST https://html.duckduckgo.com/html/` with a form body `q=<query>`.
- Results: each `.result` element (ads carry `.result--ad`) holds `a.result__a` (title; its
  `href` is `//duckduckgo.com/l/?uddg=<encoded target>&rut=…`) and `.result__snippet`. This
  markup is undocumented: it is taken from other clients of the page (pi-web-access 0.47.0), not
  from a page recorded here, because of the bot check below.
- Operators: `site:example.com` is documented
  ([Search syntax](https://duckduckgo.com/duckduckgo-help-pages/results/syntax)), with the caveat
  that advanced syntax "isn't operating 100% correctly on all queries". No date filter is
  documented ([URL parameters](https://duckduckgo.com/duckduckgo-help-pages/settings/params)).
- Bot check: on 2026-11-26 every request from this machine, whatever its User-Agent, was answered
  with HTTP 202 and a challenge page (`#challenge-form`, `.anomaly-modal__box`) and no results.
  Other clients report that the check applies to the whole client IP after a burst of requests
  and lasts 10 to 15 minutes. The backend is fragile and best-effort.
