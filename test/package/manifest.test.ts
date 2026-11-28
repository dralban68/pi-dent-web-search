import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { fileURLToPath } from "node:url";

/**
 * Package manifest of specs/web-search.md#package: what the host installs, what it provides, and
 * that the entry loads with the development and peer dependencies absent.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  files: string[];
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

/** The packages the host provides itself (specs/web-search.md#package). */
const HOST_PACKAGES = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
  "typebox",
];

test("host-provided packages are peers with the range *, never dependencies", () => {
  for (const name of HOST_PACKAGES) {
    assert.equal(manifest.dependencies[name], undefined, `${name} is a dependency`);
    assert.equal(manifest.peerDependencies[name], "*", `${name} is not a peer with range *`);
  }
});

test("the entry module loads with only the dependencies installed", async (t) => {
  // specs/web-search.md#package: the host installs the package's dependencies and provides the
  // peer packages itself, so the entry must load with devDependencies and peerDependencies absent.
  const stage = mkdtempSync(join(tmpdir(), "pi-dent-web-search-load-"));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  cpSync(join(root, "package.json"), join(stage, "package.json"));
  for (const entry of manifest.files) {
    cpSync(join(root, entry), join(stage, entry), { recursive: true });
  }
  const stageModules = join(stage, "node_modules");
  mkdirSync(stageModules);
  for (const name of Object.keys(manifest.dependencies)) {
    const target = join(stageModules, name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(join(root, "node_modules", name), target, "dir");
  }
  const result = await discoverAndLoadExtensions([join(stage, "index.ts")], stage);
  assert.deepEqual(result.errors, []);
  assert.equal(result.extensions.length, 1);
});
