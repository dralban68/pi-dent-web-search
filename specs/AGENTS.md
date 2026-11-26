# pi-dent-web-search specifications

Write and review specs per the `dev:writing-specs` skill, which defines the requirement keywords and
the conformance rule. This file holds only this repository's differences from it.

## Specs

| Spec            | Subject                                                            |
| --------------- | ------------------------------------------------------------------ |
| `web-search.md` | The `WebSearch` tool: backends, routing, result cleaning, settings |

## Differences

- A length counted in characters counts UTF-16 code units.
- Domain terms are in `.pi/pi-dent/terms.yaml`, kept with the `Terms` tool; each is defined in
  `web-search.md`.
- The backend API facts each backend section relies on, with links and the date checked, are in
  `docs/backends.md`; the spec's normative references name the same documents.
