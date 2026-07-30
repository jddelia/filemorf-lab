/**
 * Benchmark specifications — shared verbatim between the Node runner and
 * the in-browser harness (this module is bundled into the page).
 *
 * Each spec names its corpus inputs, runs the vendored FileMorf converter,
 * and carries a CORRECTNESS GATE that inspects the actual outputs (parse,
 * page counts, archive entries) — a benchmark that produced garbage must
 * fail, not post a fast time. Gates run outside the timed region.
 */
import {
  addPageNumbers,
  extractPages,
  mergePdfs,
  splitPdf,
  watermarkPdf,
} from "../vendor/pdf-converters.js";

export interface BenchOutcome {
  outputBytes: number;
  outputFiles: number;
  /** Blobs retained for the correctness gate (not part of timing). */
  blobs: Blob[];
}

export interface GateResult {
  pass: boolean;
  detail: string;
}

export interface BenchSpec {
  id: string;
  group: string;
  label: string;
  description: string;
  inputSummary: string;
  /** Corpus file names this spec consumes, in order. */
  inputs: string[];
  run: (files: File[]) => Promise<BenchOutcome>;
  gate: (outcome: BenchOutcome, inputs: File[]) => Promise<GateResult>;
}

const MERGE_FILES = Array.from(
  { length: 50 },
  (_, i) => `merge-${String(i).padStart(2, "0")}.pdf`
);

async function pageCountOf(blob: Blob): Promise<number> {
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.load(await blob.arrayBuffer());
  return doc.getPageCount();
}

async function gatePdfPages(
  blobs: Blob[],
  expectations: { blobs: number; pagesEach?: number; pagesTotal?: number }
): Promise<GateResult> {
  if (blobs.length !== expectations.blobs) {
    return {
      pass: false,
      detail: `expected ${expectations.blobs} output(s), got ${blobs.length}`,
    };
  }
  let total = 0;
  for (const blob of blobs) {
    if (blob.size === 0) {
      return { pass: false, detail: "empty output blob" };
    }
    const pages = await pageCountOf(blob); // throws on unparseable output
    total += pages;
    if (
      expectations.pagesEach !== undefined &&
      pages !== expectations.pagesEach
    ) {
      return {
        pass: false,
        detail: `output has ${pages} pages, expected ${expectations.pagesEach}`,
      };
    }
  }
  if (
    expectations.pagesTotal !== undefined &&
    total !== expectations.pagesTotal
  ) {
    return {
      pass: false,
      detail: `outputs total ${total} pages, expected ${expectations.pagesTotal}`,
    };
  }
  return {
    pass: true,
    detail: `${blobs.length} output(s), ${total} page(s), all parse`,
  };
}

function mergeBench(count: number): BenchSpec {
  return {
    id: `merge-${count}`,
    group: "Merging",
    label: `Merge ${count} PDFs`,
    description: `mergePdfs() over ${count} three-page documents.`,
    inputSummary: `${count} PDFs × 3 pages`,
    inputs: MERGE_FILES.slice(0, count),
    run: async (files) => {
      const result = await mergePdfs(files);
      return {
        outputBytes: result.blob.size,
        outputFiles: 1,
        blobs: [result.blob],
      };
    },
    gate: (outcome) =>
      gatePdfPages(outcome.blobs, { blobs: 1, pagesEach: count * 3 }),
  };
}

export const SPECS: BenchSpec[] = [
  mergeBench(2),
  mergeBench(10),
  mergeBench(50),
  {
    id: "split-20",
    group: "Splitting & extraction",
    label: "Split a 20-page PDF into single pages",
    description: "splitPdf() with no range — one output document per page.",
    inputSummary: "1 PDF × 20 pages",
    inputs: ["text-020.pdf"],
    run: async ([file]) => {
      const result = await splitPdf(file);
      return {
        outputBytes: result.blobs.reduce((sum, item) => sum + item.blob.size, 0),
        outputFiles: result.blobs.length,
        blobs: result.blobs.map((item) => item.blob),
      };
    },
    gate: (outcome) =>
      gatePdfPages(outcome.blobs, { blobs: 20, pagesEach: 1 }),
  },
  {
    id: "extract-5-of-100",
    group: "Splitting & extraction",
    label: "Extract pages 1–5 from a 100-page PDF",
    description: 'extractPages() with the range "1-5".',
    inputSummary: "1 PDF × 100 pages",
    inputs: ["text-100.pdf"],
    run: async ([file]) => {
      const result = await extractPages(file, "1-5");
      return {
        outputBytes: result.blob.size,
        outputFiles: 1,
        blobs: [result.blob],
      };
    },
    gate: (outcome) => gatePdfPages(outcome.blobs, { blobs: 1, pagesEach: 5 }),
  },
  {
    id: "page-numbers-100",
    group: "Page tools",
    label: "Number every page of a 100-page PDF",
    description: 'addPageNumbers() with the "page n of total" format.',
    inputSummary: "1 PDF × 100 pages",
    inputs: ["text-100.pdf"],
    run: async ([file]) => {
      const result = await addPageNumbers(file, { format: "n-of-total" });
      return {
        outputBytes: result.blob.size,
        outputFiles: 1,
        blobs: [result.blob],
      };
    },
    gate: async (outcome, inputs) => {
      const parsed = await gatePdfPages(outcome.blobs, {
        blobs: 1,
        pagesEach: 100,
      });
      if (!parsed.pass) return parsed;
      // Stamping must have added content: output strictly larger than input.
      if (outcome.outputBytes <= inputs[0].size) {
        return {
          pass: false,
          detail: `output (${outcome.outputBytes} B) not larger than input (${inputs[0].size} B)`,
        };
      }
      return parsed;
    },
  },
  {
    id: "watermark-100",
    group: "Page tools",
    label: "Watermark every page of a 100-page PDF",
    description: 'watermarkPdf() drawing diagonal "DRAFT" text on each page.',
    inputSummary: "1 PDF × 100 pages",
    inputs: ["text-100.pdf"],
    run: async ([file]) => {
      const result = await watermarkPdf(file, {
        text: "DRAFT",
        layout: "diagonal",
        opacity: 18,
      });
      return {
        outputBytes: result.blob.size,
        outputFiles: 1,
        blobs: [result.blob],
      };
    },
    gate: async (outcome, inputs) => {
      const parsed = await gatePdfPages(outcome.blobs, {
        blobs: 1,
        pagesEach: 100,
      });
      if (!parsed.pass) return parsed;
      if (outcome.outputBytes <= inputs[0].size) {
        return {
          pass: false,
          detail: `output (${outcome.outputBytes} B) not larger than input (${inputs[0].size} B)`,
        };
      }
      return parsed;
    },
  },
  {
    id: "zip-50",
    group: "Packaging",
    label: "Package 50 PDFs into a ZIP",
    description:
      "JSZip generateAsync with the same defaults the site's batch download uses.",
    inputSummary: "50 PDFs × 3 pages",
    inputs: MERGE_FILES,
    run: async (files) => {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      for (const file of files) {
        zip.file(file.name, await file.arrayBuffer());
      }
      const blob = await zip.generateAsync({ type: "blob" });
      return { outputBytes: blob.size, outputFiles: 1, blobs: [blob] };
    },
    gate: async (outcome) => {
      const { default: JSZip } = await import("jszip");
      const zip = await JSZip.loadAsync(await outcome.blobs[0].arrayBuffer());
      const entries = Object.keys(zip.files);
      if (entries.length !== 50) {
        return {
          pass: false,
          detail: `archive holds ${entries.length} entries, expected 50`,
        };
      }
      for (const name of entries) {
        const bytes = await zip.files[name].async("uint8array");
        if (bytes.length === 0) {
          return { pass: false, detail: `archive entry ${name} is empty` };
        }
      }
      return { pass: true, detail: "50 entries, all non-empty, archive parses" };
    },
  },
];
