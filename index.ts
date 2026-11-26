/**
 * pi-dent-web-search - see specs/web-search.md.
 *
 * Wiring only: the `WebSearch` tool and its building blocks live in lib/.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { loadSearchConfig, type SearchConfig } from "./lib/config.ts";
import { createWebSearchTool } from "./lib/tool.ts";

export default function piDentWebSearch(pi: ExtensionAPI): void {
  // Read once per extension instance, at its first session_start or first call (specs/web-search.md#configuration).
  let config: SearchConfig | undefined;
  const load = (): SearchConfig => {
    config ??= loadSearchConfig({ cwd: process.cwd() });
    return config;
  };

  pi.registerTool(createWebSearchTool(load));

  pi.on("session_start", (_event, ctx) => {
    if (config !== undefined) return;
    const loaded = load();
    if (!ctx.hasUI) return;
    for (const message of loaded.diagnostics) {
      ctx.ui.notify(`pi-dent-web-search: ${message}`, "warning");
    }
  });
}
