/**
 * Real-browser benchmarks via Playwright.
 *
 *   npm run bench:browser                          all three engines
 *   LAB_BROWSERS=chromium npm run bench:browser    subset
 *   LAB_RUNS=10 …                                  fewer timed runs (CI)
 *
 * The harness (entry.mts → esbuild bundle) runs inside a real page in
 * Chromium, Firefox, and WebKit; timings come from the page's own
 * performance.now(). Corpus bytes are hash-verified in Node before being
 * handed to the page. One correctness-gate failure fails the whole run.
 *
 * Requires browsers once: npx playwright install chromium firefox webkit
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium, firefox, webkit, type BrowserType } from "playwright";

import type { SpecMeasurement } from "../harness.mts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CORPUS_DIR = path.join(ROOT, "corpus", "files");

const WARMUP_RUNS = 2;
const TIMED_RUNS = Math.max(3, Number(process.env.LAB_RUNS) || 30);
const ENGINES: Record<string, BrowserType> = { chromium, firefox, webkit };
const requested = (process.env.LAB_BROWSERS ?? "chromium,firefox,webkit")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

async function loadVerifiedCorpusBase64(): Promise<Record<string, string>> {
  const manifest = JSON.parse(
    await readFile(path.join(ROOT, "corpus-manifest.json"), "utf8")
  ) as { files: { file: string; sha256: string }[] };

  const corpus: Record<string, string> = {};
  for (const entry of manifest.files) {
    const bytes = await readFile(path.join(CORPUS_DIR, entry.file));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== entry.sha256) {
      throw new Error(
        `Corpus drift: ${entry.file} does not match corpus-manifest.json — run \`npm run corpus\` first.`
      );
    }
    corpus[entry.file] = bytes.toString("base64");
  }
  return corpus;
}

async function bundleHarness(): Promise<string> {
  const outfile = path.join(ROOT, ".lab-build", "harness.js");
  await mkdir(path.dirname(outfile), { recursive: true });
  await build({
    entryPoints: [path.join(ROOT, "bench", "browser", "entry.mts")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    outfile,
  });
  return readFile(outfile, "utf8");
}

async function main(): Promise<void> {
  const engines = requested.filter((name) => name in ENGINES);
  if (engines.length === 0) {
    throw new Error(`LAB_BROWSERS matched nothing in ${Object.keys(ENGINES).join(", ")}`);
  }

  const corpus = await loadVerifiedCorpusBase64();
  const bundle = await bundleHarness();
  console.log(
    `Corpus verified (${Object.keys(corpus).length} files). Engines: ${engines.join(", ")}. ${TIMED_RUNS} timed runs per benchmark.\n`
  );

  const commit = (() => {
    try {
      return execSync("git rev-parse --short HEAD").toString().trim();
    } catch {
      return "unknown";
    }
  })();
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const libraries = {
    "pdf-lib": require("pdf-lib/package.json").version as string,
    jszip: require("jszip/package.json").version as string,
  };

  let gateFailures = 0;

  for (const engineName of engines) {
    const browser = await ENGINES[engineName].launch();
    const page = await (await browser.newContext()).newPage();
    page.on("pageerror", (error) => console.error(`[${engineName}] page error:`, error));
    await page.setContent("<!doctype html><title>filemorf-lab</title>");
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => Boolean(window.__lab));

    const specIds = (await page.evaluate(() => window.__lab.specIds)) as string[];
    const benchmarks: SpecMeasurement[] = [];

    for (const id of specIds) {
      const result = (await page.evaluate(
        ([specId, corpusData, options]) =>
          window.__lab.runSpec(
            specId as string,
            corpusData as Record<string, string>,
            options as { warmupRuns: number; timedRuns: number }
          ),
        [id, corpus, { warmupRuns: WARMUP_RUNS, timedRuns: TIMED_RUNS }] as const
      )) as SpecMeasurement;
      benchmarks.push(result);
      const gateNote = result.gate.pass
        ? "gate ✓"
        : `GATE FAILED: ${result.gate.detail}`;
      if (!result.gate.pass) gateFailures += 1;
      console.log(
        `[${engineName}] ${result.id}: median ${result.medianMs}ms, p95 ${result.p95Ms}ms — ${gateNote}`
      );
    }

    const version = browser.version();
    await browser.close();

    const results = {
      schema: "filemorf-lab-results/2",
      generatedAt: new Date().toISOString(),
      commit,
      environment: {
        runtime: `${engineName} ${version} (Playwright)`,
        engine: engineName,
        cpu: os.cpus()[0]?.model ?? "unknown",
        cpuCores: os.cpus().length,
        arch: process.arch,
        platform: process.platform,
        libraries,
      },
      methodology: {
        warmupRuns: WARMUP_RUNS,
        timedRuns: TIMED_RUNS,
        timer: "in-page performance.now() (driver/IPC overhead excluded)",
        corpus:
          "Seeded synthetic PDFs, hash-verified against corpus-manifest.json before injection",
        correctness:
          "Each benchmark's outputs are structurally verified in-page (PDF parse, page counts, archive entries) on an untimed run before any timing is recorded; a failed gate fails the whole run",
        code: "Vendored verbatim FileMorf converter functions (vendor/pdf-converters.ts) bundled unmodified into the page",
      },
      benchmarks,
    };

    await mkdir(path.join(ROOT, "results"), { recursive: true });
    const out = path.join(ROOT, "results", `browser-${engineName}-latest.json`);
    await writeFile(out, `${JSON.stringify(results, null, 2)}\n`);
    console.log(`[${engineName}] results written to ${path.relative(ROOT, out)}\n`);
  }

  if (gateFailures > 0) {
    console.error(`${gateFailures} correctness gate(s) FAILED.`);
    process.exit(1);
  }
}

await main();
