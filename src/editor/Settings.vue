<script setup lang="ts">
// Settings for appearance and sound, plus the account, AI and updates a host offers.
import { useSession } from './context.ts';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import type { AIAccess, AISettings, AISettingsControl } from '../host/ai.ts';
import type { AppBuild, Lifecycle } from '../host/index.ts';
import type { accountSettings } from './account-settings.ts';
import {
  effortLabel,
  settingsError,
  settingsLocked,
  speedChoice,
  updatePresentation,
  withTimeout,
  type SettingsAction,
  type SettingsInfo,
} from './settings-presentation.ts';
import { THEMES, savedTheme, useTheme } from './theme.ts';
import { holdKeys } from './keys.ts';

const props = defineProps<{
  account?: ReturnType<typeof accountSettings> | null;
  settings?: AISettingsControl | null;
  access?: AIAccess | null;
  build?: AppBuild;
  lifecycle: Lifecycle | null;
}>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const { output } = session;
const themeId = ref(savedTheme());
const chooseTheme = () => useTheme(themeId.value, { keep: true });
/** The host offers settings that need polling. */
const managed = !!(props.settings || props.access || props.lifecycle);
const api = {
  async info(): Promise<SettingsInfo> {
    const [ai, access] = await Promise.all([
      props.settings?.info() ?? null,
      props.access?.info() ?? null,
    ]);
    return { ai, access };
  },
  saveSettings: (settings: AISettings) => props.settings!.save(settings),
  checkForUpdates: () => props.lifecycle?.checkForUpdates() ?? Promise.resolve(),
  installUpdate: () => props.lifecycle?.installUpdate() ?? Promise.resolve(),
};
const dialog = ref<HTMLElement | null>(null);
const previousFocus = document.activeElement as HTMLElement | null;
const info = ref<SettingsInfo | null>(null);
const app = ref<Awaited<ReturnType<Lifecycle['info']>>>();
const appError = ref('');
const version = computed(() => {
  const { build } = props;
  if (build?.commit) return `${build.version} (${build.commit.slice(0, 8)})`;
  return build?.version ?? app.value?.version;
});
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
/** This window knows about its own request before the bridge reports all windows. */
const aiBusy = computed(
  () => !!(session.llm?.busy.value || info.value?.ai?.aiBusy || info.value?.access?.aiBusy),
);
const locked = computed(() =>
  info.value ? settingsLocked(info.value, busy.value || aiBusy.value) : true,
);
const configuring = computed(() =>
  info.value?.access?.ways.some(way => way.state.is === 'turning-on'),
);
const update = computed(() => updatePresentation(app.value?.update));

// Version and updates come from the desktop, even while its AI bridge is offline.
async function refreshApp(id: number) {
  if (!props.lifecycle) return;
  try {
    const next = await withTimeout(props.lifecycle.info(), 10000);
    if (disposed || id !== refreshId) return;
    app.value = next;
    appError.value = '';
  } catch (e) {
    if (!disposed && id === refreshId) appError.value = settingsError(e, 'load');
  }
}

async function refresh() {
  const id = ++refreshId;
  refreshing = true;
  const lifecycle = refreshApp(id);
  try {
    const next = await withTimeout(api.info(), 10000);
    if (disposed || id !== refreshId) return;
    const previous = info.value?.ai?.settings;
    const current = next.ai?.settings;
    if (
      previous?.model !== current?.model ||
      previous?.effort !== current?.effort ||
      previous?.speed !== current?.speed ||
      (model.value && next.ai && !next.ai.models.some(item => item.id === model.value))
    )
      chosen = false;
    if (next.access?.using !== info.value?.access?.using) {
      chosen = false;
      saved.value = false;
    }
    info.value = next;
    loadError.value = '';
    if (next.ai && !chosen) {
      chosen = true;
      model.value = next.ai.settings.model;
      effort.value = next.ai.settings.effort;
      speed.value = next.ai.settings.speed;
    }
  } catch (e) {
    if (!disposed && id === refreshId) {
      info.value = null;
      loadError.value = settingsError(e, 'load');
    }
  } finally {
    await lifecycle;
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
    if (kind === 'settings') {
      chosen = false;
      saved.value = true;
    }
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
type WayAction = 'turnOn' | 'cancel' | 'use' | 'remove' | 'openUsage';
async function changeWay(method: WayAction, way: string) {
  const access = props.access;
  if (access) await action(() => access[method](way), method === 'openUsage' ? 'usage' : 'access');
}
function changeModel() {
  if (!efforts.value.includes(effort.value)) effort.value = '';
  saved.value = false;
}
// The dialog holds the editor and gallery keys while open (holdKeys).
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
  void props.account?.run('check');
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
      <div v-if="account" class="settings-body">
        <h3>Account</h3>
        <p v-if="account.error" class="settings-error" role="alert">{{ account.error }}</p>
        <div class="actions">
          <template v-if="account.pending === 'sign-in'">
            <span role="status">Continue in your browser.</span>
            <button @click="account.run('cancel')">Cancel</button>
          </template>
          <span v-else-if="account.pending === 'cancel'" role="status">Canceling…</span>
          <span v-else-if="account.pending === 'sign-out'" role="status">Signing out…</span>
          <span v-else-if="account.pending === 'check'" role="status">Checking account…</span>
          <button v-else-if="!account.info" @click="account.run('check')">Try again</button>
          <template v-else-if="account.info.signedIn">
            <span class="account-email" role="status">
              <template v-if="account.info.email">
                Signed in as <strong class="as-written">{{ account.info.email }}</strong>
              </template>
              <template v-else>Signed in</template>
            </span>
            <button @click="account.run('sign-out')">Sign out</button>
          </template>
          <button v-else @click="account.run('sign-in')">Sign in with Google</button>
        </div>
        <p v-if="!account.info?.signedIn" class="help">
          You can make and save works without signing in.
        </p>
      </div>
      <div v-if="info?.access || info?.ai || update" class="settings-body">
        <template v-if="info?.access">
          <h3>AI connections</h3>
          <section
            v-for="way in info.access.ways"
            :key="way.id"
            class="ai-way"
            :aria-label="way.name"
          >
            <strong class="as-written">{{ way.name }}</strong>
            <span v-if="info.access.using === way.id"> · In use</span>
            <p v-if="way.note" class="help">{{ way.note }}</p>
            <p v-if="way.state.is === 'error'" role="alert">{{ way.state.message }}</p>
            <p v-else-if="way.state.is === 'on' && way.state.setupError" role="alert">
              {{ way.state.setupError }}
            </p>
            <div class="actions">
              <template v-if="way.state.is === 'on'">
                <button
                  v-if="info.access.using !== way.id"
                  :disabled="busy || aiBusy"
                  @click="changeWay('use', way.id)"
                >
                  Use
                </button>
                <button
                  v-if="way.kind === 'sign-in'"
                  :disabled="busy || aiBusy"
                  @click="changeWay('turnOn', way.id)"
                >
                  Choose account
                </button>
                <button v-if="way.usage" :disabled="busy" @click="changeWay('openUsage', way.id)">
                  Manage usage
                </button>
                <button :disabled="busy || aiBusy" @click="changeWay('remove', way.id)">
                  Remove
                </button>
              </template>
              <template v-else-if="way.state.is === 'turning-on'">
                <span role="status">{{
                  way.state.step === 'waiting' ? 'Waiting for setup…' : 'Connecting…'
                }}</span>
                <button
                  :disabled="busy || way.state.step === 'canceling'"
                  @click="changeWay('cancel', way.id)"
                >
                  Cancel
                </button>
              </template>
              <button v-else :disabled="busy || aiBusy" @click="changeWay('turnOn', way.id)">
                {{ way.enableLabel ?? 'Turn on' }}
              </button>
            </div>
          </section>
        </template>
        <template v-if="info?.ai">
          <h3>AI settings</h3>
          <p v-if="info.ai.runtime.state === 'ok' && info.ai.runtime.plan" class="help">
            {{ info.ai.runtime.plan.name }}
            <template v-if="info.ai.runtime.plan.rateLimit">
              · {{ info.ai.runtime.plan.rateLimit.usedPercent }}% used<span
                v-if="info.ai.runtime.plan.rateLimit.resetsAt"
              >
                · Resets
                {{
                  new Date(info.ai.runtime.plan.rateLimit.resetsAt * 1000).toLocaleString()
                }}</span
              >
            </template>
          </p>
          <p v-else-if="info.ai.runtime.state === 'setup'" class="help">
            {{ info.ai.runtime.fix }}
          </p>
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
          <p v-if="aiBusy && !configuring" class="help">
            You can change AI settings when the current request finishes.
          </p>
        </template>
        <template v-if="update">
          <h3>Updates</h3>
          <p data-testid="desktop-update" role="status">{{ update.text }}</p>
          <div v-if="update.install || update.check" class="actions">
            <button
              v-if="update.install"
              :disabled="loading || busy || aiBusy"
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
          <p v-if="update.install && configuring" class="help">
            Finish or cancel setup before restarting.
          </p>
          <p v-else-if="update.install && aiBusy" class="help">
            You can restart when the current AI request finishes. Your work is saved before den-kit
            restarts.
          </p>
          <p v-else-if="update.install" class="help">Your work is saved before den-kit restarts.</p>
        </template>
      </div>
      <p v-else-if="managed && loading" class="settings-body" role="status">Loading settings…</p>
      <p v-if="error || loadError || appError" class="settings-error" role="alert">
        {{ error || loadError || appError }}
      </p>
      <footer v-if="version" data-testid="app-version" :title="build?.commit ?? undefined">
        den-kit {{ version }}
      </footer>
    </section>
  </div>
</template>

<style scoped>
.ai-way {
  padding: 8px 0;
  border-bottom: 1px solid var(--line-subtle);
}
.account-email {
  overflow-wrap: anywhere;
  user-select: text;
}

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
  margin: 4px 24px 20px;
  user-select: text;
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
