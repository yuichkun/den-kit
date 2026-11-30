<script setup lang="ts">
// Settings: the theme of den-kit's own screens, and what the host lets the person manage
// there: the data den-kit may send (with the install's ID and how to have its data
// deleted), the AI account and model, and updates. Every host has the theme; the rest
// shows when the host provides it.
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { AIAccount, AISettings } from '../host/ai.ts';
import type { Analytics, DataChoice, DataKind, Lifecycle } from '../host/index.ts';
import { DATA_KIND_TEXT } from './data-consent.ts';
import {
  accountActions,
  accountStatus,
  effortLabel,
  settingsError,
  updatePresentation,
  withTimeout,
  type SettingsAction,
  type SettingsInfo,
} from './settings-presentation.ts';
import { THEMES, savedTheme, useTheme } from './theme.ts';

const props = defineProps<{
  account: AIAccount | null;
  lifecycle: Lifecycle | null;
  analytics: Analytics | null;
}>();
/**
 * `chosen`: the person changed what den-kit may send; the answers as the host keeps them.
 * `changed`: the person chose a theme, or saved the AI's model and effort.
 */
const emit = defineEmits<{
  close: [];
  chosen: [choice: DataChoice];
  changed: [what: { item: 'theme'; theme: string } | { item: 'ai' }];
}>();
const themeId = ref(savedTheme());
function chooseTheme() {
  useTheme(themeId.value, { keep: true });
  emit('changed', { item: 'theme', theme: themeId.value });
}
const api = {
  async info(): Promise<SettingsInfo> {
    const [account, app] = await Promise.all([
      props.account!.info(),
      props.lifecycle?.info() ?? Promise.resolve({ version: '', update: undefined }),
    ]);
    return { ...account, ...app };
  },
  saveSettings: (settings: AISettings) => props.account!.saveSettings(settings),
  signIn: () => props.account!.signIn(),
  cancelSignIn: () => props.account!.cancelSignIn(),
  signOut: () => props.account!.signOut(),
  reconnectAI: () => props.account!.reconnect(),
  openUsage: () => props.account!.openUsage(),
  checkForUpdates: () => props.lifecycle?.checkForUpdates() ?? Promise.resolve(),
  installUpdate: () => props.lifecycle?.installUpdate() ?? Promise.resolve(),
};
const dialog = ref<HTMLElement | null>(null);
const previousFocus = document.activeElement as HTMLElement | null;
const info = ref<SettingsInfo | null>(null);
const model = ref('');
const effort = ref('');
const busy = ref(false);
const error = ref('');
const loadError = ref('');
const saved = ref(false);
const loading = ref(true);
let timer: ReturnType<typeof setInterval> | undefined;
let refreshId = 0;
let disposed = false;
let refreshing = false;
const efforts = computed(
  () =>
    info.value?.models.find(m => (model.value ? m.id === model.value : m.isDefault))?.efforts ?? [],
);
const controls = computed(() => (info.value ? accountActions(info.value, busy.value) : null));
const locked = computed(() => controls.value?.locked ?? true);
const update = computed(() => updatePresentation(info.value?.update));
/** What den-kit may send, as the host keeps it (null until read), and the install's ID. */
const choice = ref<DataChoice | null>(null);
const installId = ref<string | null>(null);
const dataBusy = ref(false);
const dataError = ref('');
const copied = ref(false);

async function readData() {
  try {
    choice.value = await props.analytics!.choice();
    installId.value = await props.analytics!.installId();
  } catch {
    dataError.value = 'den-kit could not read what it may send. Close Settings and try again.';
  }
}
async function choose(kind: DataKind, box: HTMLInputElement) {
  const on = box.checked;
  dataBusy.value = true;
  dataError.value = '';
  try {
    await props.analytics!.choose({ [kind]: on });
    choice.value = { ...choice.value, [kind]: on };
    installId.value = await props.analytics!.installId();
    // Allowing usage data again makes a new ID, which was not copied.
    copied.value = false;
    emit('chosen', choice.value);
  } catch {
    box.checked = !on;
    dataError.value = 'den-kit could not keep this choice. Try again.';
  } finally {
    dataBusy.value = false;
  }
}
async function copyId() {
  try {
    await navigator.clipboard.writeText(installId.value!);
    copied.value = true;
  } catch {
    dataError.value = 'The ID could not be copied. Select it and copy it instead.';
  }
}

async function refresh(first = false) {
  const id = ++refreshId;
  refreshing = true;
  try {
    const next = await withTimeout(api.info(), 10000);
    if (disposed || id !== refreshId) return;
    info.value = next;
    loadError.value = '';
    if (first) {
      model.value = info.value.settings.model;
      effort.value = info.value.settings.effort;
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
  const settings: AISettings = { model: model.value, effort: effort.value };
  await action(() => api.saveSettings(settings), 'settings');
  if (saved.value) emit('changed', { item: 'ai' });
}
async function reconnect() {
  await action(() => api.reconnectAI(), 'reconnect');
}
function changeModel() {
  if (!efforts.value.includes(effort.value)) effort.value = '';
  saved.value = false;
}
function keys(e: KeyboardEvent) {
  e.stopImmediatePropagation(); // Keep the editor and first-launch gallery from handling dialog keys.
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
onMounted(() => {
  window.addEventListener('keydown', keys, true);
  if (props.analytics) void readData();
  if (!props.account) {
    loading.value = false;
    void nextTick().then(() => dialog.value?.focus());
    return;
  }
  void refresh(true)
    .then(() => nextTick())
    .then(() => dialog.value?.focus());
  timer = setInterval(() => {
    if (!refreshing) void refresh(!info.value);
  }, 1500);
});
onBeforeUnmount(() => {
  disposed = true;
  if (timer) clearInterval(timer);
  window.removeEventListener('keydown', keys, true);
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
      <div v-if="analytics && choice" class="settings-body" data-testid="settings-data">
        <h3>Help improve den-kit</h3>
        <label v-for="kind in analytics.kinds" :key="kind" class="kind">
          <input
            type="checkbox"
            :checked="choice[kind] === true"
            :disabled="dataBusy"
            :data-testid="`settings-data-${kind}`"
            @change="choose(kind, $event.target as HTMLInputElement)"
          />
          <span
            ><b>{{ DATA_KIND_TEXT[kind].title }}</b> — {{ DATA_KIND_TEXT[kind].detail }}</span
          >
        </label>
        <template v-if="installId">
          <div class="actions">
            <span
              >Your ID:
              <code class="install-id" data-testid="settings-install-id">{{
                installId
              }}</code></span
            ><button data-testid="settings-copy-id" @click="copyId">Copy ID</button
            ><span v-if="copied" role="status">Copied</span>
          </div>
          <p v-if="analytics.contact" class="help">
            To see or delete the usage data sent with this ID, email {{ analytics.contact }} with
            the ID.
          </p>
        </template>
        <p v-if="dataError" class="settings-error" role="alert">{{ dataError }}</p>
      </div>
      <div v-if="info" class="settings-body">
        <h3>ChatGPT</h3>
        <p data-testid="desktop-account" role="status">
          {{ accountStatus(info.codex.state, info.login, info.signedIn)
          }}<span v-if="info.signedIn && info.codex.state === 'ok' && info.codex.plan">
            · {{ info.codex.plan }}</span
          >
        </p>
        <p class="help">
          When you use ChatGPT, your requests and relevant work content are sent to OpenAI and use
          your account's allowance.
        </p>
        <div class="actions">
          <button
            v-if="controls?.signIn"
            :disabled="busy || info.aiBusy"
            data-testid="desktop-sign-in"
            @click="action(() => api.signIn(), 'sign-in')"
          >
            Sign in with ChatGPT
          </button>
          <button
            v-if="controls?.reconnect"
            :disabled="busy || info.aiBusy"
            data-testid="desktop-reconnect"
            @click="reconnect"
          >
            Reconnect AI
          </button>
          <template v-if="controls?.cancel"
            ><span v-if="info.login === 'waiting'">Complete sign-in in your browser.</span
            ><button
              :disabled="busy || info.login === 'canceling'"
              @click="action(() => api.cancelSignIn(), 'sign-in')"
            >
              Cancel sign-in
            </button></template
          >
          <template v-if="controls?.signOut"
            ><button :disabled="busy" @click="action(() => api.openUsage(), 'usage')">
              Manage usage</button
            ><button
              :disabled="busy || info.aiBusy"
              data-testid="desktop-sign-out"
              @click="action(() => api.signOut(), 'sign-out')"
            >
              Sign out
            </button></template
          >
        </div>
        <p v-if="info.loginError" class="settings-error">
          {{ settingsError(info.loginError, 'sign-in') }}
        </p>
        <h3>AI settings</h3>
        <label
          >Model<select
            v-model="model"
            data-testid="desktop-model"
            :disabled="locked"
            @change="changeModel"
          >
            <option value="">Default</option>
            <option v-for="m in info.models" :key="m.id" :value="m.id">{{ m.name }}</option>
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
        <div class="actions">
          <button :disabled="locked" data-testid="desktop-settings-save" @click="save">
            Save settings</button
          ><span v-if="saved" role="status"
            >Saved. Your next AI request will use these settings.</span
          >
        </div>
        <p v-if="info.aiBusy" class="help">
          You can change AI settings when the current request finishes.
        </p>
        <p v-else-if="controls?.cancel" class="help">
          Complete or cancel sign-in before changing AI settings.
        </p>
        <template v-if="update">
          <h3>Updates</h3>
          <p data-testid="desktop-update" role="status">{{ update.text }}</p>
          <div v-if="update.install || update.check" class="actions">
            <button
              v-if="update.install"
              :disabled="busy || info.aiBusy"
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
          <p v-if="update.install && info.aiBusy" class="help">
            You can restart when the current AI request finishes. Your work is saved before den-kit
            restarts.
          </p>
          <p v-else-if="update.install" class="help">Your work is saved before den-kit restarts.</p>
        </template>
        <footer>den-kit {{ info.version }}</footer>
      </div>
      <p v-else-if="account && loading" class="settings-body" role="status">Loading settings…</p>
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
.kind {
  justify-content: flex-start;
  align-items: flex-start;
  gap: 10px;
  line-height: 1.5;
  cursor: pointer;
}
.kind input {
  margin-top: 4px;
  flex: none;
}
.install-id {
  font-family: var(--font-mono);
  user-select: all;
}
</style>
