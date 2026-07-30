/**
 * Environment-agnostic measurement core: warmup, N timed runs, correctness
 * gate, summary statistics. Runs identically under Node and inside the
 * browser page (bundled by bench/browser/run.mts).
 */
import type { BenchSpec } from "./specs.mts";

export interface SpecMeasurement {
  id: string;
  group: string;
  label: string;
  description: string;
  inputSummary: string;
  iterations: number;
  warmupRuns: number;
  timingsMs: number[];
  medianMs: number;
  p95Ms: number;
  minMs: number;
  outputBytes: number;
  outputFiles: number;
  gate: { pass: boolean; detail: string };
}

export function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1] ?? sorted[base];
  return sorted[base] + rest * (next - sorted[base]);
}

const round1 = (value: number) => Math.round(value * 10) / 10;

export async function measureSpec(
  spec: BenchSpec,
  files: File[],
  options: { warmupRuns: number; timedRuns: number }
): Promise<SpecMeasurement> {
  // Gate FIRST, on an untimed run: if the operation produces wrong output,
  // the benchmark must fail before a single timing is recorded.
  const gateOutcome = await spec.run(files);
  const gate = await spec.gate(gateOutcome, files);

  for (let i = 0; i < options.warmupRuns; i++) {
    await spec.run(files);
  }

  const timings: number[] = [];
  let last = gateOutcome;
  for (let i = 0; i < options.timedRuns; i++) {
    const start = performance.now();
    last = await spec.run(files);
    timings.push(performance.now() - start);
  }
  const sorted = [...timings].sort((a, b) => a - b);

  return {
    id: spec.id,
    group: spec.group,
    label: spec.label,
    description: spec.description,
    inputSummary: spec.inputSummary,
    iterations: options.timedRuns,
    warmupRuns: options.warmupRuns,
    timingsMs: timings.map(round1),
    medianMs: round1(quantile(sorted, 0.5)),
    p95Ms: round1(quantile(sorted, 0.95)),
    minMs: round1(sorted[0]),
    outputBytes: last.outputBytes,
    outputFiles: last.outputFiles,
    gate,
  };
}
