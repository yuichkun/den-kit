// The work file: one file that carries a work to another computer or host. It
// is a ZIP (zip.ts) with `work.json` (the record: the document with its file
// tree), `contents/<hash>` (the contents of the files that are not text) and,
// when the work was built, `build/` (the playable build). Reading never trusts
// the file: sizes are checked before anything is read, every content must hash
// to its name, what den-kit reads itself must be what it says, and the build's
// code parts, which den-kit keeps to show them, must fit in a work's limits;
// what is broken is dropped and reported, so the work opens without it. Writing
// leaves out the contents it cannot get and says which files they are: the
// record still names those files, and reading leaves them out.
import type { Catalog } from './catalog.ts';
import { HASH, WORK_LIMITS, isContent, readFiles, sha256, sniff, typeOfPath } from './files.ts';
import type { Issue } from './issues.ts';
import { parseDocument, serializeDocument, type Refusal } from './persistence.ts';
import { PARTS_FOLDER, PLAYABLE_MANIFEST } from './playable.ts';
import { PATCH_SCHEMA, type PatchDocument } from './schema.ts';
import { ZipError, readZip, writeZip, type ZipEntry } from './zip.ts';

export const WORK_FILE_FORMAT = 'den-kit/work';
export const WORK_FILE_VERSION = 1;
/** The extension of a work file. */
export const WORK_FILE_EXTENSION = '.denkit';
/** A work's name as the start of a file name, with letters and digits of any script kept. */
export function fileStem(name: string): string {
  const stem = name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_');
  return /[\p{L}\p{N}]/u.test(stem) ? stem : 'work';
}
/** The file name a work is exported under. */
export function workFileName(name: string): string {
  return fileStem(name) + WORK_FILE_EXTENSION;
}
const RECORD = 'work.json';
const CONTENTS = 'contents/';
const BUILD = 'build/';
/**
 * work.json holds the document with every text file JSON-escaped (a quote, backslash or line break
 * takes two bytes), so it can take more than the work's files: twice the most those may hold
 * together. A work file's build.json may hold the text files as well, so it gets the same limit.
 */
const RECORD_BYTES = 2 * WORK_LIMITS.workBytes;

/** The playable build's static files, by path inside the build. */
export type PlayableBuild = Record<string, Uint8Array>;

/**
 * Write a work file. `contents` gives the bytes of each hash the work's files refer to; `missing` lists the files
 * whose contents it did not give, which the work file leaves out.
 */
export async function writeWorkFile(
  doc: PatchDocument,
  contents: (hash: string) => Promise<Uint8Array | null>,
  build?: PlayableBuild,
  catalog?: Catalog,
): Promise<{ bytes: Uint8Array; missing: string[] }> {
  return packWork(JSON.parse(serializeDocument(doc, catalog)), doc.files, contents, build);
}

/**
 * Save a copy without opening, repairing or building the document. Even a patch from another version
 * keeps its version and fields. A broken envelope or unrecognizable patch can only be kept as text.
 * Only checked file entries may request bytes from storage.
 */
export async function writeAutosaveCopy(
  raw: string,
  contents: (hash: string) => Promise<Uint8Array | null>,
) {
  let doc;
  try {
    const record = JSON.parse(raw);
    if (typeof record?.text !== 'string') return null;
    doc = JSON.parse(record.text);
  } catch {
    return null;
  }
  if (
    doc?.schema !== PATCH_SCHEMA ||
    !Number.isInteger(doc.version) ||
    ![doc.nodes, doc.edges, doc.ui, doc.files].every(
      v => v && typeof v === 'object' && !Array.isArray(v),
    )
  )
    return null;
  const report: Issue[] = [];
  const files = readFiles(doc.files, report);
  // A damaged record can understate the size of the bytes it names.
  let remaining: number = WORK_LIMITS.workBytes;
  const written = await packWork(doc, files, async hash => {
    const data = await contents(hash);
    if (
      !data ||
      data.length > WORK_LIMITS.fileBytes ||
      data.length > remaining ||
      (await sha256(data)) !== hash
    )
      return null;
    remaining -= data.length;
    return data;
  });
  return { ...written, incomplete: report.length > 0 };
}

async function packWork(
  document: unknown,
  files: PatchDocument['files'],
  contents: (hash: string) => Promise<Uint8Array | null>,
  build?: PlayableBuild,
) {
  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [
    {
      path: RECORD,
      data: encoder.encode(
        JSON.stringify({
          format: WORK_FILE_FORMAT,
          version: WORK_FILE_VERSION,
          document,
        }),
      ),
    },
  ];
  const sizes = new Map<string, number | undefined>();
  const missing: string[] = [];
  for (const [path, file] of Object.entries(files)) {
    if (!isContent(file) || !file.hash || file.url) continue;
    if (!sizes.has(file.hash)) {
      const data = await contents(file.hash);
      sizes.set(file.hash, data?.length);
      if (data) entries.push({ path: CONTENTS + file.hash, data });
    }
    if (sizes.get(file.hash) !== file.bytes) missing.push(path);
  }
  for (const [path, data] of Object.entries(build ?? {}))
    entries.push({ path: BUILD + path, data });
  return { bytes: writeZip(entries), missing: missing.sort() };
}

export type ReadResult =
  | {
      ok: true;
      doc: PatchDocument;
      /** The contents the work's files refer to, by hash (all checked). */
      contents: Map<string, Uint8Array>;
      build: PlayableBuild;
      /** What was repaired or left out, and why. */
      report: Issue[];
    }
  | { ok: false; error: string; why: Refusal };

/** Whether files of these sizes are as many, and as large each and together, as a work's files may be. */
function fitsInWork(sizes: readonly number[]): boolean {
  return (
    sizes.length <= WORK_LIMITS.files &&
    sizes.every(size => size <= WORK_LIMITS.fileBytes) &&
    sizes.reduce((sum, size) => sum + size, 0) <= WORK_LIMITS.workBytes
  );
}

/** Read a work file. A file that is not a work file, or is damaged as a whole, is refused with a reason. */
export async function readWorkFile(bytes: Uint8Array, catalog: Catalog): Promise<ReadResult> {
  let entries: ZipEntry[];
  try {
    entries = readZip(bytes, {
      maxEntryBytes: WORK_LIMITS.fileBytes,
      maxBytesOf: path =>
        path === RECORD || path === BUILD + PLAYABLE_MANIFEST
          ? RECORD_BYTES
          : // A code part too large for a work does not refuse the work: the code parts are left out below.
            path.startsWith(BUILD + PARTS_FOLDER)
            ? Infinity
            : undefined,
      // The playable build is made from the record and the contents, and may add as much again.
      maxTotalBytes: 2 * (RECORD_BYTES + WORK_LIMITS.workBytes),
      maxEntries: WORK_LIMITS.files * 4,
    });
  } catch (error) {
    if (error instanceof ZipError) return { ok: false, error: error.message, why: error.why };
    throw error;
  }
  const record = entries.find(e => e.path === RECORD);
  if (!record)
    return {
      ok: false,
      error: 'This is not a den-kit work file (it has no work.json).',
      why: 'not-a-work',
    };
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(record.data));
  } catch {
    return {
      ok: false,
      error: 'The work file is damaged (its work.json is not JSON).',
      why: 'damaged',
    };
  }
  const head = data as { format?: unknown; version?: unknown; document?: unknown };
  if (!head || head.format !== WORK_FILE_FORMAT)
    return { ok: false, error: 'This is not a den-kit work file.', why: 'not-a-work' };
  if (typeof head.version !== 'number' || head.version > WORK_FILE_VERSION)
    return {
      ok: false,
      error: `This work was saved by a newer den-kit (work file version ${String(head.version)}); update den-kit to open it.`,
      why: 'newer',
    };
  const parsed = parseDocument(head.document, catalog, 'import');
  if (!parsed.ok) return parsed;
  const report = [...parsed.report];
  const doc = parsed.doc;

  const stored = new Map<string, Uint8Array>();
  /** Contents that do not hash to their name: each file that uses them is said below. */
  const damaged = new Set<string>();
  const build: PlayableBuild = {};
  for (const entry of entries) {
    if (entry.path.startsWith(CONTENTS)) {
      const hash = entry.path.slice(CONTENTS.length);
      if (!HASH.test(hash) || (await sha256(entry.data)) !== hash) {
        damaged.add(hash);
        continue;
      }
      stored.set(hash, entry.data);
    } else if (entry.path.startsWith(BUILD)) build[entry.path.slice(BUILD.length)] = entry.data;
  }
  const parts = Object.keys(build).filter(path => path.startsWith(PARTS_FOLDER));
  if (!fitsInWork(parts.map(path => build[path]!.length))) {
    for (const path of parts) delete build[path];
    report.push({
      severity: 'warning',
      code: 'dropped-built-parts',
      message:
        'The code parts as the work file has them built are more than a work may hold; left out. They show once the workspace builds them.',
    });
  }
  const contents = new Map<string, Uint8Array>();
  const files = { ...doc.files };
  for (const [path, file] of Object.entries(doc.files)) {
    if (!isContent(file) || !file.hash || file.url) continue;
    const data = stored.get(file.hash);
    const leaveOut = (why: string) => {
      delete files[path];
      report.push({
        severity: 'warning',
        code: 'dropped-file',
        message: `${path}: ${why}; left out.`,
      });
    };
    if (!data)
      leaveOut(
        damaged.has(file.hash)
          ? 'its contents are damaged in the work file'
          : 'its contents are not in the work file',
      );
    else if (data.length !== file.bytes) leaveOut('its size does not match its contents');
    else if (typeOfPath(path).as && !sniff(data).includes(file.type))
      leaveOut(`it is not ${file.type}, as it says`);
    else contents.set(file.hash, data);
  }
  return { ok: true, doc: { ...doc, files }, contents, build, report };
}
