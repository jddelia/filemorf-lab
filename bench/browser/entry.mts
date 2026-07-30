/**
 * Browser harness entry — bundled by run.mts (esbuild) and injected into a
 * blank page in each engine. Exposes one function the Playwright driver
 * calls per spec; all measurement happens IN the page with the page's own
 * performance.now(), so driver/IPC overhead never lands in a timing.
 */
import { SPECS } from "../specs.mts";
import { measureSpec, type SpecMeasurement } from "../harness.mts";

interface LabApi {
  specIds: string[];
  runSpec: (
    id: string,
    corpusBase64: Record<string, string>,
    options: { warmupRuns: number; timedRuns: number }
  ) => Promise<SpecMeasurement>;
}

function base64ToFile(name: string, base64: string): File {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], name, { type: "application/pdf" });
}

const api: LabApi = {
  specIds: SPECS.map((spec) => spec.id),
  async runSpec(id, corpusBase64, options) {
    const spec = SPECS.find((candidate) => candidate.id === id);
    if (!spec) throw new Error(`Unknown spec ${id}`);
    const files = spec.inputs.map((name) => {
      const data = corpusBase64[name];
      if (!data) throw new Error(`Spec ${id} missing corpus file ${name}`);
      return base64ToFile(name, data);
    });
    return measureSpec(spec, files, options);
  },
};

declare global {
  interface Window {
    __lab: LabApi;
  }
}

window.__lab = api;
