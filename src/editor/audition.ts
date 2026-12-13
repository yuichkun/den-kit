// The Assets panel owns one preview. A work or file replaced at the same
// path must stop it too, even if a later undo brings that path back.
import { onScopeDispose, ref, watch } from 'vue';
import { assetsOf, assetSource, type AssetMeta } from '../work/ui.ts';
import type { KitSession } from './session.ts';

export function useAudition(session: KitSession, active: () => boolean) {
  const playing = ref<string | null>(null);
  let source = '';
  function stop() {
    if (playing.value) session.engine.stopPreview();
  }
  function toggle(asset: AssetMeta) {
    const same = playing.value === asset.id;
    stop();
    if (same || !active()) return;
    const url = session.assetUrls.value[asset.id];
    if (!url || !session.engine.running) {
      session.toast('warn', 'The sound is not ready to preview.');
      return;
    }
    playing.value = asset.id;
    source = assetSource(asset);
    session.engine.preview(url, error => {
      playing.value = null;
      if (error) session.toast('warn', error);
    });
  }
  watch([session.loadEpoch, active], stop, { flush: 'sync' });
  watch(
    session.doc,
    doc => {
      if (!playing.value) return;
      const current = assetsOf(doc.files)[playing.value];
      if (!current || assetSource(current) !== source) stop();
    },
    { flush: 'sync' },
  );
  onScopeDispose(stop);
  return { playing, toggle, stop };
}
