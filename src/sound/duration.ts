// Read only media metadata for the asset list. The panel and code parts can
// ask about every sound at once. Share a read by its resolved URL and release
// the media element before starting the next one.
import type { AssetStore } from '../work/asset-store.ts';
import { WORK_LIMITS } from '../work/files.ts';

const READERS = 2;
const known = new Map<string, Promise<number | null>>();
const waiting: Array<() => void> = [];
let reading = 0;

/** Seconds, or null for unreadable audio. Use the URL resolved for these contents, not the work path. */
export function soundDuration(
  url: string,
  store?: Pick<AssetStore, 'holdUrl'>,
): Promise<number | null> {
  if (!url || typeof Audio === 'undefined') return Promise.resolve(null);
  const cached = known.get(url);
  if (cached) return cached;
  const duration = new Promise<number | null>(resolve => {
    function start() {
      // Undo may release the URL while its metadata read is still in the queue.
      const release = store?.holdUrl(url);
      if (release === null) {
        resolve(null);
        return;
      }
      reading++;
      const audio = new Audio();
      const timer = setTimeout(() => finish(null), 10000);
      function finish(seconds: number | null) {
        clearTimeout(timer);
        audio.onloadedmetadata = audio.onerror = null;
        audio.removeAttribute('src');
        audio.load();
        release?.();
        resolve(seconds);
        reading--;
        while (reading < READERS && waiting.length) waiting.shift()!();
      }
      audio.preload = 'metadata';
      audio.onloadedmetadata = () =>
        finish(Number.isFinite(audio.duration) ? audio.duration : null);
      audio.onerror = () => finish(null);
      audio.src = url;
    }
    if (reading < READERS) start();
    else waiting.push(start);
  });
  known.set(url, duration);
  if (known.size > WORK_LIMITS.files) known.delete(known.keys().next().value!);
  void duration.then(seconds => {
    if (seconds === null && known.get(url) === duration) known.delete(url);
  });
  return duration;
}
