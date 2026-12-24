// The peaks of a sound asset, for a row that draws its waveform (the Assets panel and the
// feedback form). A work can have hundreds of sounds, so a row asks for its peaks only while
// it is in view, and drops the request when it scrolls away or changes.
import { computed, ref, watch, type Ref } from 'vue';
import type { AssetMeta } from '../work/ui.ts';
import { useSession } from './context.ts';

/**
 * `drawn` says whether the row draws a waveform now; it gives another value when the sound
 * changes. `waveform` is the path of an SVG whose viewBox is `0 -255 <peaks.length> 510`.
 */
export function useAssetPeaks(
  row: Ref<HTMLElement | undefined>,
  asset: () => AssetMeta,
  drawn: () => unknown,
) {
  const session = useSession();
  const peaks = ref<Uint8Array | null>(null);
  watch([row, drawn], ([element, on], _, onCleanup) => {
    peaks.value = null;
    if (!element || !on) return;
    let request: AbortController | undefined;
    const observer = new IntersectionObserver(entries => {
      request?.abort();
      if (!entries.at(-1)?.isIntersecting) return;
      const controller = new AbortController();
      request = controller;
      void session.assets.waveform(asset(), controller.signal).then(result => {
        if (controller.signal.aborted) return;
        peaks.value = result;
        observer.disconnect();
      });
    });
    observer.observe(element);
    onCleanup(() => {
      request?.abort();
      observer.takeRecords();
      observer.disconnect();
    });
  });
  const waveform = computed(() =>
    Array.from(peaks.value ?? [], (peak, i) => {
      const height = Math.max(8, peak);
      return `M${i + 0.5} -${height}V${height}`;
    }).join(''),
  );
  return { peaks, waveform };
}
