<script setup lang="ts">
// Settings: the theme of den-kit's own screens, and what the host lets the person manage
// there: the AI's model, effort and speed, the AI account or an API key, and updates. Every
// host has the theme; the rest shows when the host provides it. A key goes to the host when
// the person submits it and the field is emptied: Settings never gets it back.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { AIAccount, AISettings, AISettingsControl } from '../host/ai.ts';
import type { Lifecycle } from '../host/index.ts';
import {
  accountActions,
  accountStatus,
  effortLabel,
  keyActions,
  looksLikeKey,
  settingsError,
  settingsLocked,
  speedChoice,
  updatePresentation,
  withTimeout,
  type SettingsAction,
  type SettingsInfo,
} from './settings-presentation.ts';
import { THEMES, savedTheme, useTheme } from './theme.ts';
import { composing, holdKeys } from './keys.ts';

const props = defineProps<{
  settings: AISettingsControl | null;
  account: AIAccount | null;
  lifecycle: Lifecycle | null;
}>();
const emit = defineEmits<{ close: [] }>();
const themeId = ref(savedTheme());
const chooseTheme = () => useTheme(themeId.value, { keep: true });
/** The host offers something besides the theme. */
const managed = !!(props.settings || props.account || props.lifecycle);
const api = {
  async info(): Promise<SettingsInfo> {
    const [ai, account, app] = await Promise.all([
      props.settings?.info() ?? null,
      props.account?.info() ?? null,
      props.lifecycle?.info() ?? { version: '', update: undefined },
    ]);
    return { ai, account, ...app };
  },
  saveSettings: (settings: AISettings) => props.settings!.save(settings),
  signIn: () => props.account!.signIn(),
  cancelSignIn: () => props.account!.cancelSignIn(),
  signOut: () => props.account!.signOut(),
  useKey: (key: string) => props.account!.key!.use(key),
  removeKey: () => props.account!.key!.remove(),
  reconnectAI: () => props.account!.reconnect(),
  openUsage: () => props.account!.openUsage(),
  checkForUpdates: () => props.lifecycle?.checkForUpdates() ?? Promise.resolve(),
  installUpdate: () => props.lifecycle?.installUpdate() ?? Promise.resolve(),
};
const dialog = ref<HTMLElement | null>(null);
const keyField = ref<HTMLInputElement | null>(null);
const previousFocus = document.activeElement as HTMLElement | null;
const info = ref<SettingsInfo | null>(null);
const model = ref('');
const effort = ref('');
/** The person's speed: kept while they look at a model without it, which shows the standard speed. */
const speed = ref('');
const busy = ref(false);
const error = ref('');
const loadError = ref('');
const saved = ref(false);
const loading = ref(true);
/** The choices start from the host's settings, once, when they first arrive. */
let chosen = false;
let timer: ReturnType<typeof setInterval> | undefined;
let refreshId = 0;
let disposed = false;
let refreshing = false;
const models = computed(() => info.value?.ai?.models ?? []);
const efforts = computed(
  () => models.value.find(m => (model.value ? m.id === model.value : m.isDefault))?.efforts ?? [],
);
const speeds = computed(() => speedChoice(models.value, model.value, speed.value));
const shownSpeed = computed({
  get: () => speeds.value.value,
  set: (value: string) => {
    speed.value = value;
  },
});
const controls = computed(() => (info.value?.account ? accountActions(info.value.account) : null));
/** The key the person is typing; emptied as soon as it is handed to the host. */
const key = ref('');
const keyControls = computed(() =>
  props.account?.key && info.value?.account ? keyActions(info.value.account) : null,
);
const locked = computed(() => (info.value ? settingsLocked(info.value, busy.value) : true));
/** A request is running: the AI settings and the restart wait for it. */
const aiBusy = computed(() => !!(info.value?.ai?.aiBusy || info.value?.account?.aiBusy));
const update = computed(() => updatePresentation(info.value?.update));

async function refresh() {
  const id = ++refreshId;
  refreshing = true;
  try {
    const next = await withTimeout(api.info(), 10000);
    if (disposed || id !== refreshId) return;
    info.value = next;
    loadError.value = '';
    if (next.ai && !chosen) {
      chosen = true;
      model.value = next.ai.settings.model;
      effort.value = next.ai.settings.effort;
      speed.value = next.ai.settings.speed;
    }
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
  saved.value = false;
  ++refreshId;
  refreshing = false;
  try {
    await withTimeout(fn());
    if (kind === 'settings') saved.value = true;
    await refresh();
  } catch (e) {
    error.value = settingsError(e, kind);
  } finally {
    busy.value = false;
  }
}
async function save() {
  if (!info.value || locked.value) return;
  const settings: AISettings = {
    model: model.value,
    effort: effort.value,
    speed: shownSpeed.value,
  };
  await action(() => api.saveSettings(settings), 'settings');
}
async function useKey() {
  const entered = key.value;
  if (!looksLikeKey(entered)) {
    error.value = settingsError(new Error('Invalid API key.'), 'key');
    return;
  }
  key.value = '';
  await action(() => api.useKey(entered.trim()), 'key');
}
async function reconnect() {
  await action(() => api.reconnectAI(), 'reconnect');
}
function changeModel() {
  if (!efforts.value.includes(effort.value)) effort.value = '';
  saved.value = false;
}
// The dialog holds every key while open (holdKeys), so the editor and first-launch gallery behind it hear none.
function keys(e: KeyboardEvent) {
  // Enter in the API key's field does what its button does: the field hears no key of its own.
  if (
    e.key === 'Enter' &&
    !composing(e) &&
    document.activeElement === keyField.value &&
    key.value.trim()
  ) {
    e.preventDefault();
    void useKey();
  }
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
      <div v-if="info && (info.account || info.ai || update || info.version)" class="settings-body">
        <template v-if="info.account">
          <h3>ChatGPT</h3>
          <p data-testid="desktop-account" role="status">
            {{ accountStatus(info.account.codex.state, info.account.login, info.account.signedIn)
            }}<span
              v-if="
                info.account.signedIn &&
                info.account.codex.state === 'ok' &&
                info.account.codex.plan
              "
            >
              · {{ info.account.codex.plan }}</span
            >
          </p>
          <p class="help">
            When you use ChatGPT, your requests and relevant work content are sent to OpenAI and use
            your account's allowance.
          </p>
          <div class="actions">
            <button
              v-if="controls?.signIn"
              :disabled="busy || info.account.aiBusy"
              data-testid="desktop-sign-in"
              @click="action(() => api.signIn(), 'sign-in')"
            >
              Sign in with ChatGPT
            </button>
            <button
              v-if="controls?.reconnect"
              :disabled="busy || info.account.aiBusy"
              data-testid="desktop-reconnect"
              @click="reconnect"
            >
              Reconnect AI
            </button>
            <template v-if="controls?.cancel"
              ><span v-if="info.account.login === 'waiting'">Complete sign-in in your browser.</span
              ><button
                :disabled="busy || info.account.login === 'canceling'"
                @click="action(() => api.cancelSignIn(), 'sign-in')"
              >
                Cancel sign-in
              </button></template
            >
            <template v-if="controls?.signOut"
              ><button :disabled="busy" @click="action(() => api.openUsage(), 'usage')">
                Manage usage</button
              ><button
                :disabled="busy || info.account.aiBusy"
                data-testid="desktop-sign-out"
                @click="action(() => api.signOut(), 'sign-out')"
              >
                Sign out
              </button></template
            >
          </div>
          <p v-if="info.account.loginError" class="settings-error">
            {{ settingsError(info.account.loginError, 'sign-in') }}
          </p>
          <template v-if="keyControls">
            <h3>OpenAI API key</h3>
            <template v-if="keyControls.enter">
              <label
                >API key<input
                  ref="keyField"
                  v-model="key"
                  type="password"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="sk-…"
                  data-testid="desktop-key"
                  :disabled="busy || info.account.aiBusy"
              /></label>
              <div class="actions">
                <button
                  :disabled="busy || info.account.aiBusy || !key.trim()"
                  data-testid="desktop-key-use"
                  @click="useKey"
                >
                  Use this key
                </button>
              </div>
              <p class="help">
                Without a ChatGPT plan, you can use AI with an OpenAI API key. den-kit does not show
                the key again after you enter it.
              </p>
            </template>
            <template v-else>
              <p data-testid="desktop-key-status" role="status">Using an API key</p>
              <div class="actions">
                <button
                  :disabled="busy || info.account.aiBusy"
                  data-testid="desktop-key-remove"
                  @click="action(() => api.removeKey(), 'key-remove')"
                >
                  Remove key
                </button>
              </div>
              <p class="help">
                Your requests and relevant work content are sent to OpenAI and are charged to the
                key's account. After you remove the key, AI requests need a sign-in or a new key.
              </p>
            </template>
          </template>
        </template>
        <template v-if="info.ai">
          <h3>AI settings</h3>
          <label
            >Model<select
              v-model="model"
              data-testid="desktop-model"
              :disabled="locked"
              @change="changeModel"
            >
              <option value="">Default</option>
              <option v-for="m in models" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select></label
          >
          <label
            >Reasoning effort<select
              v-model="effort"
              data-testid="desktop-effort"
              :disabled="locked"
              @change="saved = false"
            >
              <option value="">Default</option>
              <option v-for="e in efforts" :key="e" :value="e">{{ effortLabel(e) }}</option>
            </select></label
          >
          <template v-if="speeds.show">
            <label
              >Speed<select
                v-model="shownSpeed"
                data-testid="desktop-speed"
                :disabled="locked || !speeds.speeds.length"
                @change="saved = false"
              >
                <option value="">Standard</option>
                <option v-for="s in speeds.speeds" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select></label
            >
            <p v-for="s in speeds.speeds" :key="s.id" class="help">
              {{ s.name }}: {{ s.description }}
            </p>
            <p v-if="!speeds.speeds.length" class="help">
              This model offers only the standard speed.
            </p>
          </template>
          <div class="actions">
            <button :disabled="locked" data-testid="desktop-settings-save" @click="save">
              Save settings</button
            ><span v-if="saved" role="status"
              >Saved. Your next AI request will use these settings.</span
            >
          </div>
          <p v-if="info.ai.note" class="help" data-testid="settings-note">{{ info.ai.note }}</p>
          <p v-if="aiBusy" class="help">
            You can change AI settings when the current request finishes.
          </p>
          <p v-else-if="controls?.cancel" class="help">
            Complete or cancel sign-in before changing AI settings.
          </p>
        </template>
        <template v-if="update">
          <h3>Updates</h3>
          <p data-testid="desktop-update" role="status">{{ update.text }}</p>
          <div v-if="update.install || update.check" class="actions">
            <button
              v-if="update.install"
              :disabled="busy || aiBusy"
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
          <p v-if="update.install && aiBusy" class="help">
            You can restart when the current AI request finishes. Your work is saved before den-kit
            restarts.
          </p>
          <p v-else-if="update.install" class="help">Your work is saved before den-kit restarts.</p>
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
select,
input {
  min-width: 180px;
  max-width: 300px;
}
button,
select,
input {
  border: 1px solid var(--line-subtle);
  background: var(--app-field);
  color: inherit;
  border-radius: var(--radius-control);
  padding: 8px 12px;
  font: inherit;
  cursor: pointer;
}
input {
  flex: 1;
  cursor: text;
}
button:disabled,
select:disabled,
input:disabled {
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
