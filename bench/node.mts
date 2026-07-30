/**
 * Node runner.
 *
 *   npm run bench:node
 *
 * Verifies the corpus against corpus-manifest.json (hash gate), then runs
 * every spec with its correctness gate and LAB_RUNS timed iterations
 * (default 30; CI uses 10). Node executes the same pure-JS pdf-lib/JSZip
 * code paths browsers do; per-engine browser numbers come from
 * bench:browser. Writes results/node-latest.json; a failing gate fails the
 * process.
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SPECS } from "./specs.mts";
import { measureSpec, type SpecMeasurement } from "./harness.mts";

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_DIR = path.join(ROOT, "corpus", "files");

const WARMUP_RUNS = 2;
const TIMED_RUNS = Math.max(3, Number(process.env.LAB_RUNS) || 30);

async function loadVerifiedCorpus(): Promise<Map<string, File>> {
  const manifest = JSON.parse(
    await readFile(path.join(ROOT, "corpus-manifest.json"), "utf8")
  ) as { files: { file: string; sha256: string }[] };

  const files = new Map<string, File>();
  for (const entry of manifest.files) {
    const bytes = await readFile(path.join(CORPUS_DIR, entry.file));
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (sha256 !== entry.sha256) {
      throw new Error(
        `Corpus drift: ${entry.file} does not match corpus-manifest.json — run \`npm run corpus\` first.`
      );
    }
    files.set(
      entry.file,
      new File([bytes], entry.file, { type: "application/pdf" })
    );
  }
  return files;
}

async function main(): Promise<void> {
  const corpus = await loadVerifiedCorpus();
  console.log(
    `Corpus verified (${corpus.size} files). Running ${SPECS.length} benchmarks × ${TIMED_RUNS} timed runs…\n`
  );

  const benchmarks: SpecMeasurement[] = [];
  let gateFailures = 0;
  for (const spec of SPECS) {
    const files = spec.inputs.map((name) => {
      const file = corpus.get(name);
      if (!file) throw new Error(`Spec ${spec.id} wants unknown corpus file ${name}`);
      return file;
    });
    const result = await measureSpec(spec, files, {
      warmupRuns: WARMUP_RUNS,
      timedRuns: TIMED_RUNS,
    });
    benchmarks.push(result);
    const gateNote = result.gate.pass ? "gate ✓" : `GATE FAILED: ${result.gate.detail}`;
    if (!result.gate.pass) gateFailures += 1;
    console.log(
      `${result.id}: median ${result.medianMs}ms, p95 ${result.p95Ms}ms, ${result.outputFiles} file(s), ${result.outputBytes} bytes — ${gateNote}`
    );
  }

  const commit = (() => {
    try {
      return execSync("git rev-parse --short HEAD").toString().trim();
    } catch {
      return "unknown";
    }
  })();

  const results = {
    schema: "filemorf-lab-results/2",
    generatedAt: new Date().toISOString(),
    commit,
    environment: {
      runtime: `Node.js ${process.version}`,
      engine: "node",
      cpu: os.cpus()[0]?.model ?? "unknown",
      cpuCores: os.cpus().length,
      arch: process.arch,
      platform: process.platform,
      libraries: {
        "pdf-lib": require("pdf-lib/package.json").version as string,
        jszip: require("jszip/package.json").version as string,
      },
    },
    methodology: {
      warmupRuns: WARMUP_RUNS,
      timedRuns: TIMED_RUNS,
      timer: "performance.now()",
      corpus: "Seeded synthetic PDFs, hash-verified against corpus-manifest.json before running",
      correctness:
        "Each benchmark's outputs are structurally verified (PDF parse, page counts, archive entries) on an untimed run before any timing is recorded; a failed gate fails the whole run",
      code: "Vendored verbatim FileMorf converter functions (vendor/pdf-converters.ts) plus JSZip packaging as used by the site's batch download",
    },
    benchmarks,
  };

  await mkdir(path.join(ROOT, "results"), { recursive: true });
  const out = path.join(ROOT, "results", "node-latest.json");
  await writeFile(out, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`\nResults written to ${path.relative(ROOT, out)} (commit ${commit}).`);

  if (gateFailures > 0) {
    console.error(`\n${gateFailures} correctness gate(s) FAILED.`);
    process.exit(1);
  }
}

await main();
