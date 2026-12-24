import { unzipSync } from "fflate";
import { KnownProblem } from "../engine/problems.js";

/** A feature file with its path inside the archive, folders separated by "/". */
export interface FeatureFile {
  path: string;
  data: Buffer;
}

export interface FeatureArchive {
  files: FeatureFile[];
  /** Files of other types, left out. */
  otherFiles: number;
  /** Feature files inside folders the settings skip. */
  skippedFiles: number;
}

/** Feature files are text; more than this unpacked is not a set of feature files. */
const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;
const FEATURE = /\.feature$/i;

export function isZip(data: Buffer): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && [0x03, 0x05].includes(data[2]!);
}

/**
 * Names are UTF-8 when the archive says so. Some archivers write UTF-8 without saying it, and then
 * the name is read as Latin-1: reading the same bytes as UTF-8 tells the two apart.
 */
function fileName(name: string): string {
  let decoded = name;
  if (/[\u0080-\u00ff]/.test(name) && !/[\u0100-\uffff]/.test(name)) {
    try {
      decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(name, "latin1"));
    } catch {
      // Really Latin-1.
    }
  }
  // macOS keeps accents as separate characters; the same name must look the same on every computer.
  return decoded.normalize("NFC").replace(/\\/g, "/").split("/").filter((part) => part && part !== "." && part !== "..").join("/");
}

/** Feature files of a ZIP archive, or the one feature file itself, in the order of their paths. */
export function readFeatureFiles(name: string, data: Buffer, skipFolders: string[]): FeatureArchive {
  if (!isZip(data)) {
    if (!FEATURE.test(name)) {
      throw new KnownProblem({
        key: "gherkin-not-readable",
        title: `"${name}" is neither a ZIP archive nor a .feature file.`,
        hint: "On the Feature files step choose the folder with the feature files, or upload a ZIP archive of it.",
        fix: { step: "file" },
      });
    }
    return { files: [{ path: name, data }], otherFiles: 0, skippedFiles: 0 };
  }
  const skipped = new Set(skipFolders.map((folder) => folder.trim().toLowerCase()).filter(Boolean));
  let otherFiles = 0;
  let skippedFiles = 0;
  let unpacked = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data, {
      filter: (entry) => {
        const path = fileName(entry.name);
        const folders = path.split("/").slice(0, -1);
        // Folders of the system (__MACOSX) and hidden ones (.git) hold no features of the user.
        if (entry.name.endsWith("/") || folders.some((folder) => folder.startsWith(".") || folder === "__MACOSX") || /(^|\/)\.[^/]*$/.test(path)) {
          return false;
        }
        if (!FEATURE.test(path)) {
          otherFiles += 1;
          return false;
        }
        if (folders.some((folder) => skipped.has(folder.toLowerCase()))) {
          skippedFiles += 1;
          return false;
        }
        unpacked += entry.originalSize;
        if (unpacked > MAX_UNPACKED_BYTES) {
          throw new Error(`the feature files take more than ${MAX_UNPACKED_BYTES / 1024 / 1024} MB unpacked`);
        }
        return true;
      },
    });
  } catch (error) {
    throw new KnownProblem({
      key: "gherkin-not-readable",
      title: `"${name}" cannot be read as a ZIP archive.`,
      hint: "The archive may be damaged, protected with a password or too large. Create it again from the folder with the feature files, or choose the folder itself on the Feature files step.",
      fix: { step: "file" },
      detail: error instanceof Error ? error.message : String(error),
    });
  }
  const files = Object.entries(entries)
    .map(([path, content]) => ({ path: fileName(path), data: Buffer.from(content) }))
    // Compared by code, so the order does not depend on the language of the computer.
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, otherFiles, skippedFiles };
}

/** Folders all files share, e.g. src/test/resources: they tell nothing about a scenario. */
export function commonFolders(paths: string[]): string[] {
  const folders = paths.map((path) => path.split("/").slice(0, -1));
  const [first = [], ...rest] = folders;
  let length = first.length;
  for (const other of rest) {
    let same = 0;
    while (same < length && same < other.length && other[same] === first[same]) {
      same += 1;
    }
    length = same;
  }
  return first.slice(0, length);
}
