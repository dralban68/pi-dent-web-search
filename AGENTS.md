# pi-dent-web-search

A pi extension whose `WebSearch` tool searches the web through a configurable backend and returns
ranked links and snippets. pi-dent bundles it through its `pi.extensions`.

This repository follows the dev repo standard.

## Read first

| Document                                  | Holds, and when to read it                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| `specs/AGENTS.md`                         | The spec list and this repository's spec conventions — read before any spec     |
| `docs/backends.md`                        | The backend API facts the spec relies on, with links — read before a backend    |
| pi-dent-agent `docs/pi-extension-repo.md` | The pinned pi release, loading and running — read before touching the toolchain |

## Commands

```sh
pnpm check        # the done-set: typecheck, lint, fmt:check, test
pnpm test
pnpm typecheck
pnpm lint
pnpm fmt          # rewrites files, Markdown included
pnpm fmt:check
pi -ne -e ./      # run pi with only this extension loaded
```

## Rules

- `index.ts` is wiring only; the tool and its building blocks live in `lib/`.
- Tests never reach the real internet: backends get a fake `fetch` through the test seam of
  `specs/web-search.md`.
- No tracked file holds an absolute home path or the user's name, except the publishing fields of
  `package.json`; write `<absolute path of …>`. `test/no-personal-paths.test.ts` enforces it.
- pi-dent-web-search owns the `WebSearch` tool and the `webSearch` key of `pi-dent.conf`.
- Published to npm, so `package.json` is not `private`: the one accepted dev audit finding, as in
  pi-dent-web. pi-dent-agent bundles this package at an exact version.
