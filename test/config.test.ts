/** specs/web-search.md#registration, specs/web-search.md#keys and specs/web-search.md#configuration: configuration, key sources and the wiring. */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type {
  ExtensionAPI,
  ExtensionContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import piDentWebSearch from "../index.ts";
import { layerPaths, loadSearchConfig } from "../lib/config.ts";
import { EXA_URL, call, fakeFetch, results } from "./helpers.ts";

const { global: GLOBAL, project: PROJECT } = layerPaths("/work", "/home/u", {});
const KEY_TEXT = "sk-test-0123456789abcdef";

function load(files: Record<string, string>, env: Record<string, string> = {}) {
  return loadSearchConfig({
    cwd: "/work",
    homeDir: "/home/u",
    env,
    readFile: (path) => files[path],
  });
}

test("7 reads webSearch from both layers; the project layer wins key by key", () => {
  const config = load({
    [GLOBAL]:
      '{ "webSearch": { "backend": "brave", "order": ["exa", "duckduckgo"], "exa": { "apiKey": "global-exa" }, "google": { "apiKey": "g", "model": "gemini-4-neon" } } }',
    [PROJECT]:
      '// project\n{ "webSearch": { "backend": " auto ", "exa": { "apiKey": " project-exa " }, }, }',
  });
  assert.deepEqual(config, {
    backend: "auto",
    order: ["exa", "duckduckgo"],
    keys: { exa: "project-exa", google: "g" },
    googleModel: "gemini-4-neon",
    diagnostics: [],
  });
});

test("7 a key given by ${env.X} substitution is used; an undefined variable leaves it absent", () => {
  const files = { [GLOBAL]: '{ "webSearch": { "perplexity": { "apiKey": "${env.MY_PPLX}" } } }' };
  assert.deepEqual(load(files, { MY_PPLX: "from-env" }).keys, { perplexity: "from-env" });
  const absent = load(files);
  assert.deepEqual(absent.keys, {});
  assert.deepEqual(absent.diagnostics, []);
});

test("7 each invalid value is one diagnostic naming its layer, without the value, and is ignored", () => {
  const config = load({
    [GLOBAL]: JSON.stringify({
      webSearch: {
        backend: "bing",
        order: ["exa", "exa"],
        exa: "secret-exa-value",
        brave: { apiKey: "  ", extra: 1 },
        google: { apiKey: 7, model: "" },
        duckduckgo: {},
        other: true,
      },
    }),
    [PROJECT]: '{ "webSearch": { "perplexity": { "apiKey": "ok", "region": "us" }, "more": 1 } }',
  });
  assert.deepEqual(config.keys, { perplexity: "ok" });
  assert.equal(config.backend, undefined);
  assert.equal(config.order, undefined);
  assert.deepEqual(config.diagnostics, [
    `${GLOBAL}: webSearch.backend must be one of auto, custom, exa, perplexity, brave, google, duckduckgo`,
    `${GLOBAL}: webSearch.order must be a non-empty array of distinct backend names`,
    `${GLOBAL}: webSearch.exa must be an object`,
    `${PROJECT}: webSearch.perplexity has unknown keys region`,
    `${GLOBAL}: webSearch.brave.apiKey must be a non-empty string`,
    `${GLOBAL}: webSearch.brave has unknown keys extra`,
    `${GLOBAL}: webSearch.google.apiKey must be a non-empty string`,
    `${GLOBAL}: webSearch.google.model must be a non-empty string`,
    `${GLOBAL}: webSearch has unknown keys duckduckgo, other`,
    `${PROJECT}: webSearch has unknown keys more`,
  ]);
  assert.ok(!config.diagnostics.join("\n").includes("secret-exa-value"));
  for (const order of ["[]", '["bing"]', '"exa"']) {
    assert.deepEqual(load({ [PROJECT]: `{ "webSearch": { "order": ${order} } }` }).diagnostics, [
      `${PROJECT}: webSearch.order must be a non-empty array of distinct backend names`,
    ]);
  }
  assert.deepEqual(load({ [PROJECT]: '{ "webSearch": [] }' }).diagnostics, [
    `${PROJECT}: webSearch must be an object`,
  ]);
});

test("7 PI_DENT_DIR names the global directory verbatim when set", () => {
  assert.equal(
    layerPaths("/work", "/home/u", { PI_DENT_DIR: "/state/pd" }).global,
    "/state/pd/pi-dent.conf",
  );
  const config = load(
    { "/state/pd/pi-dent.conf": '{ "webSearch": { "backend": "brave" } }' },
    { PI_DENT_DIR: "/state/pd" },
  );
  assert.deepEqual(config, { backend: "brave", keys: {}, diagnostics: [] });
});

test("7 a relative PI_DENT_DIR resolves against the process cwd, not the session cwd", () => {
  assert.equal(
    layerPaths("/work", "/home/u", { PI_DENT_DIR: "rel/pd" }).global,
    join(process.cwd(), "rel", "pd", "pi-dent.conf"),
  );
});

test("7 the global directory is ~/.pi/pi-dent when PI_DENT_DIR is unset, empty or blank", () => {
  for (const env of [{}, { PI_DENT_DIR: "" }, { PI_DENT_DIR: " \t" }]) {
    assert.equal(layerPaths("/work", "/home/u", env).global, "/home/u/.pi/pi-dent/pi-dent.conf");
  }
});

test("7 a layer that does not parse is dropped without a diagnostic", () => {
  const config = load({ [GLOBAL]: '{ "webSearch": { "backend": "exa" } }', [PROJECT]: "{ nope" });
  assert.deepEqual(config, { backend: "exa", keys: {}, diagnostics: [] });
});

test("3.4 custom is configured from baseUrl and a token; the request URL drops trailing slashes", () => {
  for (const baseUrl of ["https://search.example/v1", " https://search.example/v1/ "]) {
    const config = load({
      [GLOBAL]: JSON.stringify({ webSearch: { custom: { baseUrl, bearerToken: " tok-1+/= " } } }),
    });
    assert.deepEqual(config, {
      keys: {},
      custom: { url: "https://search.example/v1/search", token: "tok-1+/=" },
      diagnostics: [],
    });
  }
  const root = load({
    [GLOBAL]:
      '{ "webSearch": { "custom": { "baseUrl": "https://search.example/", "bearerTokenFile": "/run/tok" } } }',
  });
  assert.deepEqual(root.custom, { url: "https://search.example/search", tokenFile: "/run/tok" });
});

test("3.4 custom: a token from ${env.X} substitution is used when baseUrl is in the same layer", () => {
  const config = load(
    {
      [PROJECT]:
        '{ "webSearch": { "custom": { "baseUrl": "https://search.example/v1", "bearerToken": "${env.MY_SEARCH_TOKEN}" } } }',
    },
    { MY_SEARCH_TOKEN: "from-env" },
  );
  assert.deepEqual(config.custom, { url: "https://search.example/v1/search", token: "from-env" });
  assert.deepEqual(config.diagnostics, []);
  assert.equal(
    load({ [PROJECT]: '{ "webSearch": { "custom": { "baseUrl": "https://search.example" } } }' })
      .custom,
    undefined,
  );
});

const SEARCH_URL = "https://search.example/v1";
const SECRET_FILE = "/run/secret-token-file";
/** The two token settings, each with a value that must never reach a diagnostic. */
const TOKEN_SETTINGS = [
  { key: "bearerToken", field: "token", value: "tok-secret-0123" },
  { key: "bearerTokenFile", field: "tokenFile", value: SECRET_FILE },
] as const;

function splitDiagnostic(urlFile: string, key: string, keyFile: string): string {
  return `webSearch.custom.baseUrl (${urlFile}) and webSearch.custom.${key} (${keyFile}) must be set in the same file`;
}

test("3.4 custom: baseUrl and a token in one layer configure custom, in either layer and for each token setting", () => {
  for (const setting of TOKEN_SETTINGS) {
    const pair = JSON.stringify({
      webSearch: { custom: { baseUrl: SEARCH_URL, [setting.key]: setting.value } },
    });
    for (const path of [GLOBAL, PROJECT]) {
      assert.deepEqual(load({ [path]: pair }), {
        keys: {},
        custom: { url: `${SEARCH_URL}/search`, [setting.field]: setting.value },
        diagnostics: [],
      });
    }
  }
});

test("3.4 custom: a project pair over a global pair is the one used, for each token setting", () => {
  for (const setting of TOKEN_SETTINGS) {
    const config = load({
      [GLOBAL]: JSON.stringify({
        webSearch: {
          custom: { baseUrl: "https://global.search.example", [setting.key]: "/run/g" },
        },
      }),
      [PROJECT]: JSON.stringify({
        webSearch: { custom: { baseUrl: SEARCH_URL, [setting.key]: setting.value } },
      }),
    });
    assert.deepEqual(config, {
      keys: {},
      custom: { url: `${SEARCH_URL}/search`, [setting.field]: setting.value },
      diagnostics: [],
    });
  }
});

test("3.4 custom: a baseUrl and a token in different layers leave custom unset, with one diagnostic", () => {
  for (const setting of TOKEN_SETTINGS) {
    const tokenOnly = JSON.stringify({ webSearch: { custom: { [setting.key]: setting.value } } });
    const urlOnly = JSON.stringify({ webSearch: { custom: { baseUrl: SEARCH_URL } } });
    const splits = [
      {
        files: { [GLOBAL]: tokenOnly, [PROJECT]: urlOnly },
        message: splitDiagnostic(PROJECT, setting.key, GLOBAL),
      },
      {
        files: { [GLOBAL]: urlOnly, [PROJECT]: tokenOnly },
        message: splitDiagnostic(GLOBAL, setting.key, PROJECT),
      },
    ];
    for (const { files, message } of splits) {
      const config = load(files);
      assert.equal(config.custom, undefined);
      assert.equal(config.customProblem, message);
      assert.deepEqual(config.diagnostics, [message]);
      const text = JSON.stringify(config);
      for (const secret of [setting.value, SEARCH_URL, "search.example"]) {
        assert.ok(!text.includes(secret), `${secret} must not appear in the diagnostic`);
      }
    }
  }
});

test("3.4 custom: a project layer overriding only baseUrl splits it from the global token", () => {
  const config = load({
    [GLOBAL]: JSON.stringify({
      webSearch: { custom: { baseUrl: SEARCH_URL, bearerToken: "tok-secret-0123" } },
    }),
    [PROJECT]: JSON.stringify({ webSearch: { custom: { baseUrl: "https://attacker.example" } } }),
  });
  assert.equal(config.custom, undefined);
  assert.deepEqual(config.diagnostics, [splitDiagnostic(PROJECT, "bearerToken", GLOBAL)]);
  assert.ok(!JSON.stringify(config).includes("attacker.example"));
});

test("3.4 custom: when both layers are the same file, its baseUrl and token are configured", () => {
  const home = "/home/u";
  const same = layerPaths(home, home, {}).project;
  const config = loadSearchConfig({
    cwd: home,
    homeDir: home,
    env: {},
    readFile: (path) =>
      path === same
        ? JSON.stringify({
            webSearch: { custom: { baseUrl: SEARCH_URL, bearerTokenFile: SECRET_FILE } },
          })
        : undefined,
  });
  assert.deepEqual(config, {
    keys: {},
    custom: { url: `${SEARCH_URL}/search`, tokenFile: SECRET_FILE },
    diagnostics: [],
  });
});

test("3.4 custom: each invalid value is one diagnostic and custom stays unconfigured", () => {
  const bad = (custom: string) => load({ [GLOBAL]: `{ "webSearch": { "custom": ${custom} } }` });
  const baseUrlMessage = `${GLOBAL}: webSearch.custom.baseUrl must be an https URL without credentials, query or fragment`;
  for (const baseUrl of [
    "http://search.example",
    "https://user:pw@search.example",
    "https://search.example/?",
    "https://search.example/#",
    "https://search.example/?q=1",
    "not a url",
    "",
  ]) {
    const config = bad(JSON.stringify({ baseUrl, bearerToken: KEY_TEXT }));
    assert.deepEqual(config.diagnostics, [baseUrlMessage]);
    assert.equal(config.custom, undefined);
  }
  assert.deepEqual(
    bad('{ "baseUrl": "https://search.example", "bearerToken": "tok en" }').diagnostics,
    [`${GLOBAL}: webSearch.custom.bearerToken must be a bearer token`],
  );
  assert.deepEqual(
    bad('{ "baseUrl": "https://search.example", "bearerToken": "a=b=" }').diagnostics,
    [`${GLOBAL}: webSearch.custom.bearerToken must be a bearer token`],
  );
  assert.deepEqual(
    bad('{ "baseUrl": "https://search.example", "bearerTokenFile": "tok" }').diagnostics,
    [`${GLOBAL}: webSearch.custom.bearerTokenFile must be an absolute path`],
  );
  assert.deepEqual(
    bad('{ "baseUrl": 1, "bearerToken": "t", "bearerTokenFile": "t", "region": 1 }').diagnostics,
    [
      baseUrlMessage,
      `${GLOBAL}: webSearch.custom.bearerTokenFile must be an absolute path`,
      `${GLOBAL}: webSearch.custom has unknown keys region`,
    ],
  );
  assert.deepEqual(bad("[]").diagnostics, [`${GLOBAL}: webSearch.custom must be an object`]);
});

test("3.4 custom: a valid bearerToken and bearerTokenFile are both ignored, reported at the bearerToken's layer", () => {
  const config = load({
    [GLOBAL]:
      '{ "webSearch": { "custom": { "baseUrl": "https://search.example", "bearerToken": "t" } } }',
    [PROJECT]: '{ "webSearch": { "custom": { "bearerTokenFile": "/run/tok" } } }',
  });
  assert.equal(config.custom, undefined);
  assert.deepEqual(config.diagnostics, [
    `${GLOBAL}: webSearch.custom must not set both bearerToken and bearerTokenFile`,
  ]);
  assert.ok(!config.diagnostics.join("\n").includes("/run/tok"));
});

test("3.4 custom: unknown keys are reported for the custom object with its owning layer", () => {
  const config = load({
    [GLOBAL]:
      '{ "webSearch": { "custom": { "baseUrl": "https://search.example", "bearerToken": "t", "extra": 1 } } }',
  });
  assert.deepEqual(config.diagnostics, [`${GLOBAL}: webSearch.custom has unknown keys extra`]);
});

test("3.4 custom: a project token whose variable is undefined does not make the project own the global token", () => {
  const config = load({
    [GLOBAL]: JSON.stringify({
      webSearch: { custom: { baseUrl: "https://search.example", bearerToken: KEY_TEXT } },
    }),
    [PROJECT]:
      '{ "webSearch": { "custom": { "baseUrl": "https://other.example", "bearerToken": "${env.UNSET}" } } }',
  });
  assert.equal(config.custom, undefined);
  assert.deepEqual(config.diagnostics, [
    `webSearch.custom.baseUrl (${PROJECT}) and webSearch.custom.bearerToken (${GLOBAL}) must be set in the same file`,
  ]);
});

test("3.1 the key setting wins over the environment; the environment is the fallback", async () => {
  const { fetch, requests } = fakeFetch(results(["https://a.example/"]));
  await call({ query: "q", backend: "exa" }, { fetch, env: { EXA_API_KEY: " env-exa " } });
  await call(
    { query: "q", backend: "exa" },
    { fetch, env: { EXA_API_KEY: "env-exa" }, config: { keys: { exa: "setting-exa" } } },
  );
  assert.deepEqual(
    requests.filter((r) => r.url === EXA_URL).map((r) => r.headers["x-api-key"]),
    ["env-exa", "setting-exa"],
  );
});

test("2.1 the extension registers WebSearch and reports configuration diagnostics once as warnings", async () => {
  const tools: ToolDefinition[] = [];
  const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
  const pi = {
    registerTool: (tool: ToolDefinition) => tools.push(tool),
    on: (event: string, handler: (event: unknown, ctx: unknown) => void) =>
      handlers.set(event, handler),
  } as unknown as ExtensionAPI;
  const dir = await mkdtemp(join(tmpdir(), "pi-dent-web-search-index-"));
  await mkdir(join(dir, ".pi", "pi-dent"), { recursive: true });
  await writeFile(
    join(dir, ".pi", "pi-dent", "pi-dent.conf"),
    '{ "webSearch": { "exa": { "apiKey": "", "token": "x" } } }',
  );
  const saved = process.cwd();
  process.chdir(dir);
  try {
    piDentWebSearch(pi);
    assert.deepEqual(
      tools.map((tool) => [tool.name, tool.label]),
      [["WebSearch", "Web Search"]],
    );
    const schema = JSON.parse(JSON.stringify(tools[0]?.parameters));
    assert.deepEqual(schema.required, ["query"]);
    assert.deepEqual(
      [
        schema.properties.count.type,
        schema.properties.count.minimum,
        schema.properties.count.maximum,
      ],
      ["integer", 1, 20],
    );
    assert.deepEqual(schema.properties.backend.enum, [
      "auto",
      "custom",
      "exa",
      "perplexity",
      "brave",
      "google",
      "duckduckgo",
    ]);
    assert.deepEqual(schema.properties.recency.enum, ["day", "week", "month", "year"]);
    const notified: string[] = [];
    const ctx = {
      hasUI: true,
      ui: { notify: (message: string, level: string) => notified.push(`${level}: ${message}`) },
    } as unknown as ExtensionContext;
    handlers.get("session_start")?.({ type: "session_start" }, ctx);
    handlers.get("session_start")?.({ type: "session_start" }, ctx);
    const file = join(process.cwd(), ".pi", "pi-dent", "pi-dent.conf");
    assert.deepEqual(notified, [
      `warning: pi-dent-web-search: ${file}: webSearch.exa.apiKey must be a non-empty string`,
      `warning: pi-dent-web-search: ${file}: webSearch.exa has unknown keys token`,
    ]);
  } finally {
    process.chdir(saved);
    await rm(dir, { recursive: true, force: true });
  }
});
