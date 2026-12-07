import { describe, test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";
import * as ts from "typescript";
import { generateLoaderArtifacts } from "../loader-generator";
import { LanguageEntry } from "../types";

/**
 * These tests run the code the extension GENERATES, not just look at it: the emitted
 * TypeScript is transpiled and evaluated in a sandbox whose globals stand in for a
 * browser tab (window, navigator, sessionStorage) or for the server (none of them).
 */

const LANGUAGES: LanguageEntry[] = [
  { code: "en-US", default: true, active: true, rank: 1 },
  { code: "pt-BR", active: true, rank: 2 },
  { code: "es-ES", active: true, rank: 3 },
  { code: "fr-FR", active: true, rank: 4 }
];
const AVAILABLE = LANGUAGES.map(l => l.code);
const DEFAULT = "en-US";

async function generate(angularCore?: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tg-loader-"));
  if (angularCore) {
    await fs.writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ dependencies: { "@angular/core": angularCore } }),
      "utf8"
    );
  }
  await generateLoaderArtifacts({
    workspaceRoot: root,
    srcDir: "src",
    outputRoot: "src/assets/i18n",
    baseLocaleCode: DEFAULT,
    languages: LANGUAGES,
    baseFiles: [],
    updateMode: "recreate",
    languagesJsonPath: "src/app/core/json/language-code.json"
  });
  return path.join(root, "src", "translate");
}

async function readGenerated(fileName: string, angularCore?: string): Promise<string> {
  const translateDir = await generate(angularCore);
  return fs.readFile(path.join(translateDir, fileName), "utf8");
}

function transpile(source: string, fileName: string): ts.TranspileOutput {
  return ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      experimentalDecorators: true
    }
  });
}

type Storage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

function memoryStorage(initial: Record<string, string> = {}): Storage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: key => { data.delete(key); }
  };
}

/** Globals of a browser tab at `search`, whose user prefers `languages`. */
function browserTab(opts: { search?: string; languages?: string[]; session?: Storage }): Record<string, unknown> {
  const languages = opts.languages ?? [];
  return {
    window: { location: { search: opts.search ?? "" } },
    navigator: { languages, language: languages[0] },
    sessionStorage: opts.session ?? memoryStorage()
  };
}

let resolverSource: string | undefined;

/** Evaluates the generated resolver with the given globals and returns its exports. */
async function loadResolver(globals: Record<string, unknown> = {}): Promise<any> {
  resolverSource ??= await readGenerated("tg-language-resolver.ts");
  const output = transpile(resolverSource, "tg-language-resolver.ts");
  assert.deepEqual(output.diagnostics ?? [], [], "generated resolver must parse");
  const module = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(output.outputText, { module, exports: module.exports, URLSearchParams, ...globals });
  return module.exports;
}

describe("generated tg-language-resolver: resolveLanguage (browser, then ?lang=, then the selector)", () => {
  test("uses the browser language, matched by its primary subtag", async () => {
    const { resolveLanguage } = await loadResolver();
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { browserLanguages: ["pt"] }), "pt-BR");
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { browserLanguages: ["es-MX"] }), "es-ES");
  });

  test("takes the first browser preference that matches an available language", async () => {
    const { resolveLanguage } = await loadResolver();
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { browserLanguages: ["de-DE", "fr-CA", "pt-BR"] }), "fr-FR");
  });

  test("falls back to the default when no browser language matches", async () => {
    const { resolveLanguage } = await loadResolver();
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { browserLanguages: ["de-DE", "ja"] }), DEFAULT);
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, {}), DEFAULT);
  });

  test("?lang= overrides the browser language and leaves the other parameters alone", async () => {
    const { resolveLanguage } = await loadResolver();
    const search = "?utm_source=instagram&lang=es-ES&utm_campaign=jan27";
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { browserLanguages: ["pt-BR"], search }), "es-ES");
  });

  test("?lang= accepts the short tag, any letter case and an underscore", async () => {
    const { resolveLanguage } = await loadResolver();
    const browser = { browserLanguages: ["en-US"] };
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { ...browser, search: "?lang=pt" }), "pt-BR");
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { ...browser, search: "?lang=PT-br" }), "pt-BR");
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { ...browser, search: "?lang=pt_BR" }), "pt-BR");
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { ...browser, search: "lang=es" }), "es-ES");
  });

  test("ignores an invalid or unavailable ?lang= and keeps the browser language", async () => {
    const { resolveLanguage } = await loadResolver();
    const browser = { browserLanguages: ["pt-BR"] };
    for (const search of ["?lang=", "?lang=zz", "?lang=de-DE", "?lang=%3Cscript%3E", "?lang=pt-BR-<x>", "?language=es"]) {
      assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { ...browser, search }), "pt-BR", search);
    }
  });

  test("a ?lang= remembered from an earlier page applies when the URL has none", async () => {
    const { resolveLanguage } = await loadResolver();
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { browserLanguages: ["pt-BR"], search: "", urlLanguage: "es-ES" }), "es-ES");
  });

  test("the URL's own ?lang= beats a remembered one", async () => {
    const { resolveLanguage } = await loadResolver();
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { search: "?lang=fr", urlLanguage: "es-ES" }), "fr-FR");
  });

  test("the language picked in the selector beats ?lang= and the browser", async () => {
    const { resolveLanguage } = await loadResolver();
    const sources = { browserLanguages: ["pt-BR"], search: "?lang=es-ES", urlLanguage: "es-ES", selectedLanguage: "fr-FR" };
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, sources), "fr-FR");
  });

  test("a saved pick that is no longer available is ignored", async () => {
    const { resolveLanguage } = await loadResolver();
    assert.equal(resolveLanguage(AVAILABLE, DEFAULT, { search: "?lang=es", selectedLanguage: "de-DE" }), "es-ES");
  });
});

describe("generated tg-language-resolver: resolveStartupLanguage (reads the tab)", () => {
  test("reads navigator.languages and the URL's ?lang=", async () => {
    const { resolveStartupLanguage } = await loadResolver(browserTab({ languages: ["pt-BR", "en"] }));
    assert.equal(resolveStartupLanguage(AVAILABLE, DEFAULT), "pt-BR");

    const withLang = await loadResolver(browserTab({ languages: ["pt-BR"], search: "?lang=es-ES&utm_medium=social" }));
    assert.equal(withLang.resolveStartupLanguage(AVAILABLE, DEFAULT), "es-ES");
  });

  test("falls back to navigator.language when navigator.languages is missing", async () => {
    const { resolveStartupLanguage } = await loadResolver({
      window: { location: { search: "" } },
      navigator: { language: "fr-BE" },
      sessionStorage: memoryStorage()
    });
    assert.equal(resolveStartupLanguage(AVAILABLE, DEFAULT), "fr-FR");
  });

  test("remembers a valid ?lang= for the next pages of the visit", async () => {
    const session = memoryStorage();
    const landing = await loadResolver(browserTab({ languages: ["en-US"], search: "?lang=es", session }));
    assert.equal(landing.resolveStartupLanguage(AVAILABLE, DEFAULT), "es-ES");
    assert.equal(session.data.get(landing.TG_URL_LANGUAGE_KEY), "es-ES");

    const nextPage = await loadResolver(browserTab({ languages: ["en-US"], search: "", session }));
    assert.equal(nextPage.resolveStartupLanguage(AVAILABLE, DEFAULT), "es-ES");
  });

  test("does not remember an invalid ?lang=", async () => {
    const session = memoryStorage();
    const { resolveStartupLanguage } = await loadResolver(browserTab({ languages: ["pt-BR"], search: "?lang=zz", session }));
    assert.equal(resolveStartupLanguage(AVAILABLE, DEFAULT), "pt-BR");
    assert.equal(session.data.size, 0);
  });

  test("the pick saved by the selector wins over ?lang=", async () => {
    const session = memoryStorage({ selectedLanguage: "fr-FR" });
    const { resolveStartupLanguage } = await loadResolver(browserTab({ languages: ["pt-BR"], search: "?lang=es", session }));
    assert.equal(resolveStartupLanguage(AVAILABLE, DEFAULT), "fr-FR");
  });

  test("returns the default on the server, even where a navigator global exists (Node 21+)", async () => {
    const { resolveStartupLanguage } = await loadResolver({ navigator: { languages: ["pt-BR"], language: "pt-BR" } });
    assert.equal(resolveStartupLanguage(AVAILABLE, DEFAULT), DEFAULT);
  });

  test("still resolves when storage throws (private mode, storage blocked)", async () => {
    const blocked: Storage = {
      getItem: () => { throw new Error("SecurityError"); },
      setItem: () => { throw new Error("QuotaExceededError"); },
      removeItem: () => { throw new Error("SecurityError"); }
    };
    const { resolveStartupLanguage } = await loadResolver(browserTab({ languages: ["pt-BR"], search: "?lang=es", session: blocked }));
    assert.equal(resolveStartupLanguage(AVAILABLE, DEFAULT), "es-ES");
  });
});

describe("generated tg-language-resolver: resolveCurrentLanguage and rememberSelectedLanguage", () => {
  test("keeps the language the app already runs in when nothing was picked", async () => {
    const { resolveCurrentLanguage } = await loadResolver(browserTab({ languages: ["pt-BR"] }));
    assert.equal(resolveCurrentLanguage(AVAILABLE, DEFAULT, "es-ES"), "es-ES");
  });

  test("the saved pick beats the language the app runs in", async () => {
    const session = memoryStorage({ selectedLanguage: "fr-FR" });
    const { resolveCurrentLanguage } = await loadResolver(browserTab({ languages: ["pt-BR"], session }));
    assert.equal(resolveCurrentLanguage(AVAILABLE, DEFAULT, "es-ES"), "fr-FR");
  });

  test("resolves from the browser and the URL when the app has no language yet", async () => {
    const { resolveCurrentLanguage } = await loadResolver(browserTab({ languages: ["pt-BR"] }));
    assert.equal(resolveCurrentLanguage(AVAILABLE, DEFAULT, undefined), "pt-BR");
    assert.equal(resolveCurrentLanguage(AVAILABLE, DEFAULT, "de-DE"), "pt-BR");
  });

  test("rememberSelectedLanguage saves the pick the next pages start in", async () => {
    const session = memoryStorage();
    const tab = await loadResolver(browserTab({ languages: ["pt-BR"], search: "?lang=es", session }));
    tab.rememberSelectedLanguage("fr-FR");
    assert.equal(session.data.get(tab.TG_SELECTED_LANGUAGE_KEY), "fr-FR");
    assert.equal(tab.resolveStartupLanguage(AVAILABLE, DEFAULT), "fr-FR");
  });

  test("rememberSelectedLanguage is a no-op on the server", async () => {
    const { rememberSelectedLanguage } = await loadResolver();
    assert.doesNotThrow(() => rememberSelectedLanguage("fr-FR"));
  });
});

describe("generated tg-language-selector", () => {
  const variants = [
    { name: "modern (Angular 17+)", angularCore: "^17.3.0", marker: "input<'white' | 'dark'>" },
    { name: "legacy (older / undetectable Angular)", angularCore: undefined, marker: "@Input() mode" }
  ];

  for (const variant of variants) {
    describe(variant.name, () => {
      test("is emitted in the syntax of the target Angular version", async () => {
        const source = await readGenerated("tg-language-selector.component.ts", variant.angularCore);
        assert.ok(source.includes(variant.marker), "expected " + variant.marker);
      });

      test("parses as TypeScript", async () => {
        const source = await readGenerated("tg-language-selector.component.ts", variant.angularCore);
        const output = transpile(source, "tg-language-selector.component.ts");
        assert.deepEqual(output.diagnostics ?? [], []);
      });

      test("picks the starting language through the generated resolver", async () => {
        const source = await readGenerated("tg-language-selector.component.ts", variant.angularCore);
        assert.match(source, /from '\.\/tg-language-resolver'/);
        assert.match(source, /resolveCurrentLanguage\(/);
        assert.match(source, /rememberSelectedLanguage\(language\.code\)/);
      });

      test("never touches sessionStorage directly (it does not exist during SSR)", async () => {
        const source = await readGenerated("tg-language-selector.component.ts", variant.angularCore);
        assert.doesNotMatch(source, /\bsessionStorage\./);
      });
    });
  }

  test("Angular 16 still gets the legacy variant", async () => {
    const source = await readGenerated("tg-language-selector.component.ts", "~16.2.0");
    assert.ok(source.includes("@Input() mode"));
  });
});
