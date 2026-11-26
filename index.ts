/**
 * pi-dent-web-search - see specs/web-search.md.
 *
 * Wiring only. The `WebSearch` tool is registered once it is implemented; until then the
 * extension registers nothing.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function piDentWebSearch(_pi: ExtensionAPI): void {}
