<script setup lang="ts">
// Settings for appearance, sound and app updates.
import { useSession } from './context.ts';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { Lifecycle } from '../host/index.ts';
import {
  settingsError,
  updatePresentation,
  withTimeout,
  type SettingsAction,
  type SettingsInfo,
} from './settings-presentation.ts';
import { THEMES, savedTheme, useTheme } from './theme.ts';
import { holdKeys } from './keys.ts';

const props = defineProps<{
  lifecycle: Lifecycle | null;
}>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const { output } = session;
const themeId = ref(savedTheme());
const chooseTheme = () => useTheme(themeId.value, { keep: true });
/** The host offers something besides theme and sound. */
const managed = !!props.lifecycle;
const api = {
  info: () => props.lifecycle!.info(),
  checkForUpdates: () => props.lifecycle?.checkForUpdates() ?? Promise.resolve(),
  installUpdate: () => props.lifecycle?.installUpdate() ?? Promise.resolve(),
};
const dialog = ref<HTMLElement | null>(null);
const previousFocus = document.activeElement as HTMLElement | null;
const info = ref<SettingsInfo | null>(null);
const busy = ref(false);
const error = ref('');
const loadError = ref('');
const loading = ref(true);
let timer: ReturnType<typeof setInterval> | undefined;
let refreshId = 0;
let disposed = false;
let refreshing = false;
const update = computed(() => updatePresentation(info.value?.update));

async function refresh() {
  const id = ++refreshId;
  refreshing = true;
  try {
    const next = await withTimeout(api.info(), 10000);
    if (disposed || id !== refreshId) return;
    info.value = next;
    loadError.value = '';
  } catch (e) {
    if (!disposed && id === refreshId) loadError.value = settingsError(e, 'load');
  } finally {
    if (id === refreshId) {
      refreshing = false;
      if (!disposed) loading.value = false;
    }
  }
}
async function action(fn: () => Promise<unknown>, kind: SettingsAction) {
  busy.value = true;
  error.value = '';
  ++refreshId;
  refreshing = false;
  try {
    await withTimeout(fn());
    await refresh();
  } catch (e) {
    error.value = settingsError(e, kind);
  } finally {
    busy.value = false;
  }
}
// The dialog holds every key while open (holdKeys), so the editor and first-launch gallery behind it hear none.
function keys(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    emit('close');
  }
  if (e.key === 'Tab') {
    const controls = Array.from(
      dialog.value?.querySelectorAll<HTMLElement>(
        'button:not(:disabled),select:not(:disabled),input:not(:disabled)',
      ) ?? [],
    );
    const first = controls[0],
      last = controls.at(-1);
    if (
      e.shiftKey &&
      (document.activeElement === first || document.activeElement === dialog.value)
    ) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  }
}
let releaseKeys: (() => void) | undefined;
onMounted(() => {
  releaseKeys = holdKeys(keys);
  if (!managed) {
    loading.value = false;
    void nextTick().then(() => dialog.value?.focus());
    return;
  }
  void refresh()
    .then(() => nextTick())
    .then(() => dialog.value?.focus());
  timer = setInterval(() => {
    if (!refreshing) void refresh();
  }, 1500);
});
onBeforeUnmount(() => {
  disposed = true;
  if (timer) clearInterval(timer);
  releaseKeys?.();
  previousFocus?.focus();
});
</script>

<template>
  <div class="settings-shade" @click.self="emit('close')">
    <section
      ref="dialog"
      tabindex="-1"
      class="desktop-settings"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      data-testid="desktop-settings"
    >
      <header>
        <h2 id="settings-title">Settings</h2>
        <button aria-label="Close settings" @click="emit('close')">×</button>
      </header>
      <div class="settings-body">
        <h3>Theme</h3>
        <label
          >Theme<select v-model="themeId" data-testid="settings-theme" @change="chooseTheme">
            <option v-for="t in THEMES" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select></label
        >
        <p class="help">
          The theme changes how den-kit looks. Each work's plugin screen keeps its own look.
        </p>
      </div>
      <div class="settings-body">
        <h3>Sound</h3>
        <label
          >Clip output at ±0.98
          <input
            type="checkbox"
            :checked="output.clip"
            @change="
              session.setOutput({ ...output, clip: ($event.target as HTMLInputElement).checked })
            "
          />
        </label>
        <label
          >Mute runaway sound
          <input
            type="checkbox"
            :checked="output.mute"
            @change="
              session.setOutput({ ...output, mute: ($event.target as HTMLInputElement).checked })
            "
          />
        </label>
        <p class="help">
          Mute and reset the patch if a sample is invalid or its magnitude exceeds 64.
        </p>
      </div>
      <div v-if="info && (update || info.version)" class="settings-body">
        <template v-if="update">
          <h3>Updates</h3>
          <p data-testid="desktop-update" role="status">{{ update.text }}</p>
          <div v-if="update.install || update.check" class="actions">
            <button
              v-if="update.install"
              :disabled="busy"
              data-testid="desktop-update-install"
              @click="action(() => api.installUpdate(), 'update-install')"
            >
              Restart now
            </button>
            <button
              v-if="update.check"
              :disabled="busy"
              data-testid="desktop-update-check"
              @click="action(() => api.checkForUpdates(), 'update-check')"
            >
              Check for updates
            </button>
          </div>
          <p v-if="update.install" class="help">Your work is saved before den-kit restarts.</p>
        </template>
        <footer v-if="info.version">den-kit {{ info.version }}</footer>
      </div>
      <p v-else-if="managed && loading" class="settings-body" role="status">Loading settings…</p>
      <p v-if="error || loadError" class="settings-error" role="alert">{{ error || loadError }}</p>
    </section>
  </div>
</template>

<style scoped>
.settings-shade {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--app-canvas) 60%, transparent);
  padding: 24px;
}
.desktop-settings {
  width: min(580px, 100%);
  max-height: 90vh;
  overflow: auto;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  color: var(--text-primary);
  box-shadow: var(--shadow-dialog);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line-subtle);
}
h2 {
  margin: 0;
  font-size: 20px;
}
h3 {
  margin: 22px 0 10px;
  font-size: 15px;
}
h3:first-child {
  margin-top: 0;
}
.settings-body {
  padding: 20px 24px;
}
p {
  line-height: 1.6;
  font-size: 14px;
  margin: 8px 0;
}
.help,
footer {
  color: var(--text-muted);
  font-size: 12px;
}
footer {
  margin-top: 24px;
}
label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin: 12px 0;
  font-size: 14px;
}
select {
  min-width: 180px;
  max-width: 300px;
}
button,
select {
  border: 1px solid var(--line-subtle);
  background: var(--app-field);
  color: inherit;
  border-radius: var(--radius-control);
  padding: 8px 12px;
  font: inherit;
  cursor: pointer;
}
button:disabled,
select:disabled {
  opacity: 0.5;
  cursor: default;
}
.actions {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  font-size: 13px;
}
.settings-error {
  color: var(--state-danger);
  padding: 0 24px 16px;
}
.settings-body .settings-error {
  padding: 0;
}
</style>
