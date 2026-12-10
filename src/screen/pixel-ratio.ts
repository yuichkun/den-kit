// Physical pixels per design pixel for the plugin window and the parts it displays.
import {
  computed,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  type InjectionKey,
  type Ref,
} from 'vue';

export const PIXEL_RATIO: InjectionKey<Readonly<Ref<number>>> = Symbol('den-kit-pixel-ratio');

export function providePixelRatio(scale: Readonly<Ref<number>>) {
  const density = ref(window.devicePixelRatio);
  let query: MediaQueryList;
  function watchDensity() {
    query?.removeEventListener('change', watchDensity);
    density.value = window.devicePixelRatio;
    query = matchMedia(`(resolution: ${density.value}dppx)`);
    query.addEventListener('change', watchDensity);
  }
  onMounted(watchDensity);
  onBeforeUnmount(() => query?.removeEventListener('change', watchDensity));
  provide(
    PIXEL_RATIO,
    computed(() => scale.value * density.value),
  );
}
