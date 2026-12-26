// Audio assets in the sound: a sampler's sound, and what a codebox reads through
// `@den-kit/assets`. The page decodes a file at the AudioContext's rate and sends
// the samples to the running processor in chunks, which keeps them in den resident
// samples (bytes in a buffer). A resident holds as many frames as its slot's
// sound needs (assetCapacity); pointing at another asset sends new samples, and
// recompiles only when the new sound is longer than the resident holds.
import { withDeadline } from '../work/deadline.ts';
import type { NodeId } from '../work/schema.ts';

/** The sample rate the sound runs at (den-kit's AudioContext): audio assets are decoded at it. */
export const SOUND_RATE = 48000;
/** Frames a resident holds at least: about 1.4 s at 48 kHz. A sound this long or shorter never needs a larger one. */
export const MIN_ASSET_FRAMES = 65536;
/** Frames a resident holds at most: den's largest resident sample, about 87 s at 48 kHz. A longer sound plays this much. */
export const MAX_ASSET_FRAMES = 4194304;
/** Frames in one chunk of a sound on its way to the processor. */
export const ASSET_CHUNK_FRAMES = 16384;
/** Chunks on their way to a processor at once: each slot's ring holds 16, and den reports nothing back. */
export const ASSET_CHUNKS_IN_FLIGHT = 8;
/** Bytes a codebox's `bytes()` holds. */
export const ASSET_BYTES = 65536;

/** Where an asset's contents go in the processor: the event that loads them, and what they hold. */
export interface AssetSlot {
  event: string;
  /** left and right: the channels of a sampler's sound or of a codebox's `audio()`; bytes: a codebox's `bytes()`. */
  kind: 'left' | 'right' | 'bytes';
  /** A codebox's asset: its path. */
  path?: string;
  /** A sampler's sound: the node and the config whose value is the path. */
  node?: NodeId;
  config?: string;
  /** left and right: the frames the slot's resident holds (assetCapacity). */
  capacity?: number;
}

/** What a slot of the running processor should hold. */
export interface AssetLoad extends AssetSlot {
  /** Changes when the contents do (the content's hash, or the URL of a file den-kit ships); '' for nothing. */
  key: string;
  read: () => Promise<Uint8Array | null>;
  /** Whether the contents were usable, including decoding a sound after its bytes arrived. */
  report?: (usable: boolean) => void;
}

/**
 * The same Sampler or codebox input can have a different event and capacity in another processor.
 * Keep this processor's slots, including ones that no longer occur in the edited patch.
 */
export function updatedAssets(slots: AssetLoad[], edits: AssetLoad[]): AssetLoad[] {
  return slots.map(slot => {
    const edit = edits.find(
      other =>
        other.kind === slot.kind &&
        other.node === slot.node &&
        other.config === slot.config &&
        other.path === slot.path &&
        (slot.node !== undefined || slot.path !== undefined || other.event === slot.event),
    );
    return edit && edit.key !== slot.key
      ? { ...edit, event: slot.event, capacity: slot.capacity }
      : slot;
  });
}

/** The frames a slot's resident holds for a sound of `frames` frames: whole chunks, at least MIN_ASSET_FRAMES, at most MAX_ASSET_FRAMES. */
export function assetCapacity(frames: number | undefined): number {
  if (!frames || frames <= MIN_ASSET_FRAMES) return MIN_ASSET_FRAMES;
  return Math.min(MAX_ASSET_FRAMES, Math.ceil(frames / ASSET_CHUNK_FRAMES) * ASSET_CHUNK_FRAMES);
}

/** Decoded audio (an AudioBuffer). */
export interface Decoded {
  numberOfChannels: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

/** Audio decoded at a sample rate; null when it is not audio, or when there is no decoder here (Node). */
export async function decodeAudio(bytes: Uint8Array, sampleRate: number): Promise<Decoded | null> {
  if (typeof OfflineAudioContext === 'undefined') return null;
  try {
    return await new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(
      bytes.slice().buffer as ArrayBuffer,
    );
  } catch {
    return null;
  }
}

/** Decodings of the sounds in use, by sample rate and contents key, and how many samples each holds once decoded. */
const decodings = new Map<
  string,
  { decoding: Promise<Decoded | null | undefined>; samples: number }
>();
/** Decoded samples kept for sounds no slot may need again soon: about 96 MB. */
const DECODED_SAMPLES = 24 * 1024 * 1024;

/**
 * An asset decoded at a sample rate, shared by everything that needs it (its length, its samples): null when its
 * contents are not audio, undefined when they are not here (a read that finds nothing is not kept, so contents that
 * arrive later are read when asked next). The few sounds in use are kept, up to DECODED_SAMPLES samples together, not
 * every one ever heard. Live sound can keep playing after a timeout. A build needs to know if it timed out
 * because its sample capacity cannot grow after it has been compiled.
 */
export function decodedAsset(
  key: string,
  read: () => Promise<Uint8Array | null>,
  sampleRate: number,
  use: 'live' | 'build' = 'live',
): Promise<Decoded | null | undefined> {
  const decoding = sharedDecoding(key, read, sampleRate);
  return use === 'build' ? decoding : decoding.catch(() => undefined);
}

function sharedDecoding(
  key: string,
  read: () => Promise<Uint8Array | null>,
  sampleRate: number,
): Promise<Decoded | null | undefined> {
  const id = `${sampleRate} ${key}`;
  const kept = decodings.get(id);
  if (kept) {
    decodings.delete(id);
    decodings.set(id, kept);
    return kept.decoding;
  }
  const entry = {
    decoding: Promise.resolve<Decoded | null | undefined>(undefined),
    samples: 0,
  };
  entry.decoding = withDeadline(90_000, async signal => {
    const bytes = await read();
    signal.throwIfAborted();
    return bytes ? decodeAudio(bytes, sampleRate) : undefined;
  })
    .catch(error => {
      if (error instanceof Error && error.name === 'TimeoutError') {
        if (decodings.get(id) === entry) decodings.delete(id);
        throw error;
      }
      return undefined;
    })
    .then(audio => {
      if (audio === undefined) {
        if (decodings.get(id) === entry) decodings.delete(id);
        return undefined;
      }
      entry.samples = audio ? audio.length * audio.numberOfChannels : 0;
      let total = 0;
      for (const e of decodings.values()) total += e.samples;
      // The oldest go first; the one just decoded stays, however long.
      for (const [other, e] of decodings) {
        if (total <= DECODED_SAMPLES || e === entry) break;
        decodings.delete(other);
        total -= e.samples;
      }
      return audio;
    });
  decodings.set(id, entry);
  return entry.decoding;
}

/** What the event that loads a bytes slot carries: the bytes, up to ASSET_BYTES. */
export function bytesPayload(contents: Uint8Array | null) {
  const data = contents ? contents.slice(0, ASSET_BYTES) : new Uint8Array();
  return { data, length: data.length };
}

/**
 * The chunks that load a channel of decoded audio into a resident of `capacity` frames, in order: the first, at 0,
 * starts the sound anew, and no audio is one empty chunk at 0, which unloads.
 */
export function audioChunks(audio: Decoded | null, kind: 'left' | 'right', capacity: number) {
  return [...streamAudio(audio, kind, capacity)];
}

/**
 * Copy only the next chunk. Zero is an initial load. For a live edit only the last
 * chunk in this resident's range can release a held gate, even if another edit takes over.
 */
export function* streamAudio(
  audio: Decoded | null,
  kind: 'left' | 'right',
  capacity: number,
  batch = 0,
) {
  const end = Math.min(audio?.length ?? 0, capacity, MAX_ASSET_FRAMES);
  if (!audio || !end) {
    yield { data: new Float32Array(), offset: 0, batch };
    return;
  }
  for (let offset = 0; offset < end; offset += ASSET_CHUNK_FRAMES)
    yield {
      data: slotSamples(audio, kind, Math.min(end, offset + ASSET_CHUNK_FRAMES), offset),
      offset,
      batch: batch && offset + ASSET_CHUNK_FRAMES < end ? -1 : batch,
    };
}

/** The samples a slot gets from decoded audio: one channel (a mono sound's only channel for both), cut to the resident's capacity, non-finite samples as 0. */
export function slotSamples(
  audio: Decoded,
  kind: 'left' | 'right',
  capacity = MAX_ASSET_FRAMES,
  offset = 0,
): Float32Array {
  const frames = Math.min(audio.length, capacity, MAX_ASSET_FRAMES);
  const out = audio
    .getChannelData(kind === 'right' && audio.numberOfChannels > 1 ? 1 : 0)
    .slice(offset, frames);
  for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i]!)) out[i] = 0;
  return out;
}

/** The declarations a codebox type-checks `@den-kit/assets` against. */
export const ASSET_API_TYPES = `import type { Node } from '@unworklet/core';

/** An audio asset of the work at the processor's sample rate: two channels (a mono file has the same samples in both), up to ${MAX_ASSET_FRAMES} frames each. */
export interface AssetAudio {
  /** Frames loaded: 0 until the samples arrive, and when the work has no such file. */
  length(): Node<'i32'>;
  /** The sample of a channel (0 left, 1 right) at a position in frames; fractional positions interpolate, positions outside the sound read 0. */
  read(channel: 0 | 1, position: Node<'f64'> | Node<'f32'> | Node<'i32'>): Node<'f32'>;
}

/** Any asset of the work as bytes, up to ${ASSET_BYTES}. */
export interface AssetBytes {
  /** Bytes loaded: 0 until they arrive, and when the work has no such file. */
  length(): Node<'i32'>;
  /** The byte at an index (0 to 255); 0 outside the file. */
  at(index: Node<'i32'>): Node<'i32'>;
}

/** An audio asset, by its path written out: audio('assets/kick.wav'). */
export declare function audio(path: string): AssetAudio;
/** Any asset as bytes, by its path written out: bytes('assets/table.bin'). */
export declare function bytes(path: string): AssetBytes;
`;
