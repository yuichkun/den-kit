// The contents of the work's files that are not text, by their SHA-256. The
// record names a file's hash; the bytes live here, kept by the host's storage,
// so a saved work stays small and the same file added twice is kept once.
// Files shipped with den-kit are plain URLs. Memory holds the contents the open
// work names (`use`); others, such as those of a removed asset that undo may
// bring back, are read from the storage again when they are wanted. Without
// storage (tests) the bytes stay in memory for the session. At a start,
// `sweepContents` removes from the storage the contents no record names.
import { withDeadline } from './deadline.ts';
import { checkFile, plainFileName, sha256, shippedPath, typeOfPath, WORK_LIMITS } from './files.ts';
import { MAX_ASSET_BYTES, type AssetMeta } from './ui.ts';

/** Where contents are kept: the host's storage. */
export interface ContentStorage {
  readContent(hash: string): Promise<Uint8Array | null>;
  writeContent(hash: string, bytes: Uint8Array): Promise<void>;
}

/** What a start's sweep uses of the host's storage (src/host): its records, and the contents it keeps. */
export interface SweptStorage {
  keys(prefix: string): Promise<string[]>;
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  listContents(): Promise<string[]>;
  removeContent(hash: string): Promise<void>;
}

async function imageSize(blob: Blob, mime: string): Promise<{ width?: number; height?: number }> {
  try {
    if (mime === 'image/svg+xml') {
      const text = await blob.text();
      const svg = /<svg[^>]*>/i.exec(text)?.[0] ?? '';
      const attr = (name: string) => Number(new RegExp(`\\s${name}="([0-9.]+)`).exec(svg)?.[1]);
      const box = /viewBox="[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)"/.exec(svg);
      const width = attr('width') || Number(box?.[1]),
        height = attr('height') || Number(box?.[2]);
      return width > 0 && height > 0
        ? { width: Math.round(width), height: Math.round(height) }
        : {};
    }
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return {};
  }
}

/** The peak across channels in each time slice. A sound shorter than the
 * thumbnail repeats frames so even a single sample spans its width. */
async function decodeWaveform(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const audio = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(
      bytes.slice().buffer as ArrayBuffer,
    );
    const peaks = new Float32Array(160);
    let loudest = 0;
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const samples = audio.getChannelData(c);
      for (let i = 0; i < peaks.length; i++) {
        const start = Math.floor((i * samples.length) / peaks.length);
        const end = Math.max(start + 1, Math.floor(((i + 1) * samples.length) / peaks.length));
        let peak = peaks[i]!;
        for (let j = start; j < end; j++) {
          const value = Math.abs(samples[j]!);
          if (value > peak && Number.isFinite(value)) peak = value;
        }
        peaks[i] = peak;
        loudest = Math.max(loudest, peak);
      }
    }
    return Uint8Array.from(peaks, peak => (loudest ? Math.round((255 * peak) / loudest) : 0));
  } catch {
    return null;
  }
}

/** A file name the work can keep: plain characters, its extension kept ("file" when no other character is plain). */
export function assetName(name: string): string {
  const { stem, ext } = plainFileName(name);
  return `${stem || 'file'}${ext}`;
}

/** `assets/<name>`, numbered when that path is taken. */
export function freeAssetPath(name: string, taken: (path: string) => boolean): string {
  const clean = assetName(name);
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean,
    ext = dot > 0 ? clean.slice(dot) : '';
  for (let n = 1; ; n++) {
    const path = `assets/${n === 1 ? clean : `${stem}-${n}${ext}`}`;
    if (!taken(path)) return path;
  }
}

export class AssetError extends Error {}

function svgUrl(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

export class AssetStore {
  private readonly storage: ContentStorage | null;
  private memory = new Map<string, Uint8Array>();
  private waveforms = new Map<string, Uint8Array>();
  private measuring: Promise<Uint8Array | null> = Promise.resolve(null);
  private urls = new Map<string, { hash: string; url: Promise<string | null> }>();
  /** Only URLs in the open work accept new readers. */
  private readonly live = new Map<string, { readers: number }>();
  /** The hashes the open work names (`use`); null until told, when memory keeps every content. */
  private inUse: Set<string> | null = null;
  /** Every hash kept, read or named by the open work this session: a start's sweep leaves them, as a record may not name them yet. */
  private readonly keptHere = new Set<string>();
  private pruning: ReturnType<typeof setTimeout> | null = null;

  constructor(storage: ContentStorage | null = null) {
    this.storage = storage;
  }

  /**
   * The contents the open work names: memory keeps only these (and lets go of the URLs of the others), and the rest
   * is read from the storage when it is wanted again. Without storage, memory keeps everything.
   */
  use(hashes: Iterable<string>) {
    this.inUse = new Set(hashes);
    for (const hash of this.inUse) this.keptHere.add(hash);
    this.prune();
  }

  /** Whether this session kept or read contents with this hash, or the open work named them (a start's sweep leaves them). */
  keptThisSession(hash: string): boolean {
    return this.keptHere.has(hash);
  }

  private prune() {
    if (this.pruning) clearTimeout(this.pruning);
    this.pruning = null;
    const inUse = this.inUse;
    if (!this.storage || !inUse) return;
    for (const hash of this.memory.keys()) if (!inUse.has(hash)) this.memory.delete(hash);
    for (const [key, { hash, url }] of this.urls)
      if (!inUse.has(hash)) {
        this.urls.delete(key);
        void url.then(
          made => {
            if (!made) return;
            const entry = this.live.get(made);
            this.live.delete(made);
            if (entry?.readers === 0) URL.revokeObjectURL(made);
          },
          () => {},
        );
      }
  }

  /**
   * Keep a file's contents and describe it as an asset at a path under `assets/` that is free when
   * the file arrives; `place` gives it one that is free when it goes into the work (refused: too
   * large, or not what its name says).
   */
  async add(file: Blob & { name?: string }, taken: (path: string) => boolean): Promise<AssetMeta> {
    if (file.size > MAX_ASSET_BYTES)
      throw new AssetError(
        `"${file.name ?? 'file'}" is larger than ${MAX_ASSET_BYTES / 1024 / 1024} MB.`,
      );
    const path = freeAssetPath(file.name ?? 'file', taken);
    return this.keep(path, new Uint8Array(await file.arrayBuffer()), file.name ?? 'file');
  }

  /**
   * `meta` at a path that is free now, numbered from `name` as `add` numbers it: another file may
   * have taken the path `add` gave it while its contents were read and kept. The contents are kept
   * by hash, so only the path moves; the extension, and with it the type, stays.
   */
  place(meta: AssetMeta, name: string, taken: (path: string) => boolean): AssetMeta {
    if (!taken(meta.id)) return meta;
    const id = freeAssetPath(name, taken);
    return { ...meta, id, name: id.split('/').at(-1)! };
  }

  /**
   * Check contents for an asset at `path` as a file added by hand is checked, keep them, and describe the asset they
   * make (refused: too large, not what the path's name says, or a picture or sound the browser cannot read). `name`
   * is what a refusal calls the file.
   */
  async keep(path: string, bytes: Uint8Array, name = path.split('/').at(-1)!): Promise<AssetMeta> {
    const checked = await checkFile(path, bytes, sha256, { content: true });
    if (!checked.ok) throw new AssetError(checked.reason);
    const { type, as } = typeOfPath(path);
    const size =
      as === 'image' ? await imageSize(new Blob([bytes as BlobPart], { type }), type) : {};
    // A picture the browser cannot decode would only ever show as a gap: say so instead of keeping it.
    if (as === 'image' && type !== 'image/svg+xml' && !size.width)
      throw new AssetError(`"${name}" could not be read as a picture (the file may be damaged).`);
    // Keep only the peaks from the browser's validation decode. Node has no decoder.
    const peaks =
      as === 'audio' && typeof OfflineAudioContext !== 'undefined'
        ? await decodeWaveform(bytes)
        : undefined;
    if (peaks === null)
      throw new AssetError(`"${name}" could not be read as sound (the file may be damaged).`);
    const hash = await this.put(bytes);
    if (peaks) this.cacheWaveform(hash, peaks);
    return {
      id: path,
      name: path.split('/').at(-1)!,
      mime: type,
      bytes: bytes.length,
      hash,
      ...size,
    };
  }

  private cacheWaveform(key: string, peaks: Uint8Array) {
    this.waveforms.set(key, peaks);
    if (this.waveforms.size > WORK_LIMITS.files)
      this.waveforms.delete(this.waveforms.keys().next().value!);
  }

  /** A visible sound's 160 relative peaks (0–255). Read saved and shipped
   * files one at a time, checking the cache again when each row gets its turn. */
  async waveform(meta: AssetMeta, signal: AbortSignal): Promise<Uint8Array | null> {
    const key = meta.hash ?? (meta.url && shippedPath(meta.url));
    if (!key || signal.aborted || typeOfPath(meta.id).as !== 'audio') return null;
    const known = this.waveforms.get(key);
    if (known) return known.slice();
    if (typeof OfflineAudioContext === 'undefined') return null;
    this.measuring = this.measuring.then(async () => {
      if (signal.aborted) return null;
      const cached = this.waveforms.get(key);
      if (cached) return cached;
      const bytes = await this.read(meta).catch(() => null);
      if (!bytes || signal.aborted) return null;
      const peaks = await decodeWaveform(bytes);
      if (peaks) this.cacheWaveform(key, peaks);
      return peaks;
    });
    const peaks = await this.measuring;
    return signal.aborted || !peaks ? null : peaks.slice();
  }

  /** Keep contents; returns their hash. */
  async put(bytes: Uint8Array): Promise<string> {
    const hash = await sha256(bytes);
    // Before the write starts: a sweep running meanwhile leaves the contents on their way to the storage.
    this.keptHere.add(hash);
    if (!this.memory.has(hash)) {
      // Kept by the host first: contents the host refused are not offered as kept.
      await this.storage?.writeContent(hash, bytes);
      this.memory.set(hash, bytes);
      // Contents the work does not take up, such as a file refused for the work's limits, leave memory once the
      // change that adds them has had its turn.
      if (this.storage && this.inUse && !this.inUse.has(hash) && !this.pruning)
        this.pruning = setTimeout(() => this.prune(), 0);
    }
    return hash;
  }

  /** Keep the contents a file carried as a data: URL (My parts); returns their hash. */
  async putDataUrl(dataUrl: string): Promise<string> {
    return this.put(new Uint8Array(await (await fetch(dataUrl)).arrayBuffer()));
  }

  /** The contents with this hash, or null when they are not here. */
  async bytes(hash: string): Promise<Uint8Array | null> {
    this.keptHere.add(hash);
    const known = this.memory.get(hash);
    if (known) return known;
    const read = await this.storage?.readContent(hash);
    if (read && (!this.inUse || this.inUse.has(hash))) this.memory.set(hash, read);
    return read ?? null;
  }

  /** The bytes of an asset: its stored contents, or the file den-kit ships. */
  async read(meta: AssetMeta, signal?: AbortSignal): Promise<Uint8Array | null> {
    if (meta.hash) return this.bytes(meta.hash);
    const at = meta.url ? shippedPath(meta.url) : null;
    if (!at) return null;
    try {
      const r = await fetch(at, { signal });
      return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }

  /** A preview URL for this content and its path's media type. SVG previews have their own opaque origin. */
  async url(meta: AssetMeta): Promise<string | null> {
    if (meta.url) return shippedPath(meta.url);
    const hash = meta.hash;
    if (!hash) return null;
    const named = typeOfPath(meta.id);
    const type = named.as ? named.type : 'application/octet-stream';
    const key = `${type} ${hash}`;
    let url = this.urls.get(key)?.url;
    if (!url) {
      url = withDeadline(60_000, () => this.bytes(hash)).then(bytes => {
        // Let go of while the contents were read (the work stopped naming them): no URL for them.
        if (!bytes || this.urls.get(key)?.url !== url) return null;
        if (type === 'image/svg+xml') return svgUrl(bytes);
        const made = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
        this.live.set(made, { readers: 0 });
        return made;
      });
      this.urls.set(key, { hash, url });
      // Contents that are not here yet may come later: they are looked for again then.
      const forget = () => {
        if (this.urls.get(key)?.url === url) this.urls.delete(key);
      };
      url.then(made => made || forget(), forget);
    }
    return url;
  }

  /** Keep a URL readable until an in-flight media request finishes. Undo can
   * remove its file between setting audio.src and the browser opening it. */
  holdUrl(url: string): (() => void) | null {
    if (!url.startsWith('blob:')) return () => {};
    const entry = this.live.get(url);
    if (!entry) return null;
    entry.readers++;
    return () => {
      if (--entry.readers === 0 && !this.live.has(url)) URL.revokeObjectURL(url);
    };
  }

  /** Whether a URL `url` gave still shows its contents: one let go of, as the work stopped naming them, does not. */
  shows(url: string): boolean {
    return !url.startsWith('blob:') || this.live.has(url);
  }

  /** The asset as a data: URL (to carry it inside a My parts file). */
  async dataUrl(meta: AssetMeta): Promise<string | null> {
    const bytes = await this.read(meta);
    if (!bytes) return null;
    const blob = new Blob([bytes as BlobPart], { type: meta.mime });
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  }
}

/** The record naming the contents no record named at the last sweep. */
export const UNNAMED_CONTENTS_KEY = 'den-kit:contents:unnamed';
const HASHES = /sha256-[0-9a-f]{64}/g,
  HASH = /^sha256-[0-9a-f]{64}$/;

/**
 * At a start, remove from the storage the contents no record names (the record of a work, the code parts as last
 * built, saved parts): those no record named at the sweep before either, so contents another window kept a moment
 * before saving the record that names them stay. Contents `kept` says were kept this session stay too. A storage
 * that cannot list its contents or read every record removes nothing. Returns the hashes removed.
 */
export async function sweepContents(
  storage: SweptStorage,
  kept: (hash: string) => boolean = () => false,
): Promise<string[]> {
  const named = new Set<string>();
  let before = new Set<string>();
  let held: string[];
  try {
    // Contents first: what is kept after this list is left alone, and a record saved meanwhile is read as it is now.
    held = await storage.listContents();
    if (!Array.isArray(held)) return [];
    for (const key of await storage.keys('')) {
      const text = (await storage.read(key)) ?? '';
      if (key === UNNAMED_CONTENTS_KEY) before = new Set(text.match(HASHES) ?? []);
      else for (const hash of text.match(HASHES) ?? []) named.add(hash);
    }
  } catch {
    return [];
  }
  const unnamed = held.filter(hash => HASH.test(hash) && !named.has(hash) && !kept(hash));
  const removed: string[] = [];
  for (const hash of unnamed) {
    // Asked again before each removal: the session may have kept the contents again while an earlier one ran. Nothing
    // comes between this check and the removal starting, and a write the session starts later reaches the storage after it.
    if (!before.has(hash) || kept(hash)) continue;
    try {
      await storage.removeContent(hash);
      removed.push(hash);
    } catch {
      /* tried again at the next start */
    }
  }
  const left = unnamed.filter(hash => !removed.includes(hash) && !kept(hash));
  try {
    if (left.length) await storage.write(UNNAMED_CONTENTS_KEY, JSON.stringify(left));
    else if (before.size) await storage.remove(UNNAMED_CONTENTS_KEY);
  } catch {
    /* the next start finds them unnamed again */
  }
  return removed;
}
