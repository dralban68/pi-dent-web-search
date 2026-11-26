# pi-dent-web-search

A pi extension whose `WebSearch` tool searches the web and returns ranked links and snippets, from
Exa, Perplexity, Brave, Google (through Gemini's search grounding) or the keyless DuckDuckGo.
pi-dent bundles it through its `pi.extensions`. To read a page, use pi-dent-web's `WebFetch`.

## Install

```sh
pi -e <absolute path of this repository>   # try it for one run
```

Requires Node 26 or later, and a pi that provides the extension API
(`@earendil-works/pi-coding-agent`).

## Documentation

- `specs/web-search.md` — the `WebSearch` tool.
- `docs/backends.md` — the backend API facts it relies on, with links.
- `AGENTS.md` — how to work on the repository.

## License

MIT, see `LICENSE`.
