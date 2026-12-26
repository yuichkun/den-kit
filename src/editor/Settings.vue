<script setup lang="ts">
// Settings: sections in a column, the account on top, one section at a time. AI shows the
// services connected, the one in use and the model it uses, in that order; Data shows what
// den-kit may send (src/host/consent.ts) and the ID its usage data carries; every choice
// applies when it is made.
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { useSession } from './context.ts';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { AIAccess, AISettings, AISettingsControl, AIWay } from '../host/ai.ts';
import type { AppBuild, DataKind, Lifecycle } from '../host/index.ts';
import type { accountSettings } from './account-settings.ts';
import {
  DATA_UNCONFIRMED,
  dataBegun,
  dataChoice,
  dataText,
  type DataConsentView,
} from './data-consent.ts';
import {
  choiceText,
  effortLabel,
  settingsError,
  settingsLocked,
  speedChoice,
  updatePresentation,
  wayStatus,
  withTimeout,
  type SettingsAction,
  type SettingsInfo,
} from './settings-presentation.ts';
import { THEMES, savedTheme, themeSample, useTheme } from './theme.ts';
import { codeWord, modelWord } from './usage/catalog.ts';
import { holdKeys } from './keys.ts';

export type SettingsSection = 'ai' | 'look' | 'sound' | 'data' | 'account' | 'updates';

const props = defineProps<{
  account?: ReturnType<typeof accountSettings> | null;
  settings?: AISettingsControl | null;
  access?: AIAccess | null;
  build?: AppBuild;
  lifecycle: Lifecycle | null;
  /** The person's answer about the data den-kit may send, in a host that can send some. */
  data?: DataConsentView | null;
  /** The section to open on; AI when the host offers it. */
  section?: SettingsSection;
}>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const { output } = session;
const themeId = ref(savedTheme());
const chooseTheme = (id: string) => {
  if (id !== themeId.value) session.usage?.event('settings.change', { item: 'theme', theme: id });
  themeId.value = id;
  useTheme(id, { keep: true });
};
const setOutput = (item: 'clip' | 'mute', on: boolean) => {
  session.setOutput({ ...output.value, [item]: on });
  session.usage?.event('settings.change', { item, on });
};
const dataKinds = props.data ? dataText(props.data.consent) : null;
const choice = computed(() => dataChoice(props.data?.state ?? null));
const dataAnswer = computed(() => {
  const state = props.data?.state;
  return state?.is === 'answered' ? state : null;
});
// A brief account check need not flash a message as Settings opens.
const showDataCheck = ref(false);
watch(
  () => dataAnswer.value?.checking,
  (checking, _, cleanup) => {
    showDataCheck.value = false;
    if (!checking) return;
    const timer = setTimeout(() => (showDataCheck.value = true), 300);
    cleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);
/** The ID the usage data from here carries, while usage data is on. */
const install = computed(() => dataAnswer.value?.usage?.install ?? null);
const copied = ref<'' | 'done' | 'failed'>('');
// Turning usage data on again makes a new ID, which was not copied.
watch(install, () => (copied.value = ''));
async function setData(kind: DataKind, box: HTMLInputElement) {
  const on = box.checked;
  const saved = await props.data!.setKind(kind, on);
  // The browser toggles first. A successful edit can still be paused while
  // the account is checked, in which case the displayed choice hasn't changed.
  box.checked = choice.value[kind];
  if (!saved) return;
  // Turning usage data on is recorded as the run begins, and its records are gone once it is off.
  if (kind === 'crashes') session.usage?.event('settings.change', { item: kind, on });
}
async function copyId() {
  try {
    await navigator.clipboard.writeText(install.value!);
    copied.value = 'done';
  } catch {
    copied.value = 'failed';
  }
}
/** The host offers settings that need polling. */
const managed = !!(props.settings || props.access || props.lifecycle);
const hasAI = !!(props.settings || props.access);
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
const pane = ref<SettingsSection>(props.section ?? (hasAI ? 'ai' : 'look'));
watch(pane, () => {
  confirming.value = '';
  error.value = '';
});
watch(pane, section => session.usage?.event('settings.show', { section }), { immediate: true });
const model = ref('');
const effort = ref('');
/** The person's speed: kept while they look at a model without it, which shows the standard speed. */
const speed = ref('');
const query = ref('');
const pending = ref<SettingsAction | null>(null);
const busy = computed(() => pending.value !== null);
const error = ref('');
const loadError = ref('');
/** Shows that the last choice was saved, by what it was about. */
const saved = ref<'model' | 'way' | ''>('');
const confirming = ref('');
const loading = ref(true);
/** The choices start from the host's settings, and follow them again after each save. */
let chosen = false;
let timer: ReturnType<typeof setInterval> | undefined;
let savedTimer: ReturnType<typeof setTimeout> | undefined;
let refreshId = 0;
let disposed = false;
let refreshing = false;
const models = computed(() => info.value?.ai?.models ?? []);
const current = computed(() => models.value.find(m => m.id === model.value));
const efforts = computed(() => current.value?.efforts ?? []);
const speeds = computed(() => speedChoice(models.value, model.value, speed.value));
const shownModels = computed(() => {
  const q = query.value.trim().toLowerCase();
  return q ? models.value.filter(m => m.name.toLowerCase().includes(q)) : models.value;
});
/** This window knows about its own request before the bridge reports all windows. */
const aiBusy = computed(
  () => !!(session.llm?.busy.value || info.value?.ai?.aiBusy || info.value?.access?.aiBusy),
);
const locked = computed(() => (info.value ? settingsLocked(info.value, busy.value) : true));
const ways = computed(() => info.value?.access?.ways ?? []);
const using = computed(() => info.value?.access?.using ?? null);
/** The way in use stays here while it signs in to another account. */
const connected = computed(() =>
  ways.value.filter(w => w.state.is === 'on' || w.id === using.value),
);
const others = computed(() => ways.value.filter(w => !connected.value.includes(w)));
const configuring = computed(() => ways.value.some(way => way.state.is === 'turning-on'));
/** Connecting or removing a service waits for the running request; choosing does not. */
const holding = computed(() => busy.value || aiBusy.value || configuring.value);
const update = computed(() => updatePresentation(app.value?.update));
const plan = computed(() =>
  info.value?.ai?.runtime.state === 'ok' ? info.value.ai.runtime.plan : null,
);
const inUse = computed(() => ways.value.find(w => w.id === using.value) ?? null);
const nav = computed(() => {
  const items: { id: SettingsSection; label: string; sub: string[] }[] = [];
  if (hasAI) {
    const way = inUse.value;
    const name = models.value.find(m => m.id === info.value?.ai?.settings.model)?.name;
    items.push({
      id: 'ai',
      label: 'AI',
      sub: info.value?.ai ? [way?.name ?? '', name ?? ''].filter(Boolean) : ['Not set up'],
    });
  }
  items.push({
    id: 'look',
    label: 'Appearance',
    sub: [THEMES.find(t => t.id === themeId.value)?.name ?? ''],
  });
  items.push({
    id: 'sound',
    label: 'Sound',
    sub: [output.value.clip && output.value.mute ? 'Safety on' : 'Safety changed'],
  });
  if (props.data) {
    const on = props.data.consent.kinds.filter(kind => choice.value[kind]);
    items.push({
      id: 'data',
      label: 'Data',
      sub: !props.data.state
        ? []
        : on.length
          ? on.map(kind => dataKinds![kind].title + ' on')
          : ['Sending nothing'],
    });
  }
  if (props.lifecycle)
    items.push({
      id: 'updates',
      label: 'Updates',
      sub: [update.value?.install ? 'Ready to install' : ''],
    });
  return items;
});
const status = (way: AIWay) => wayStatus(way);

// Version and updates come from the desktop, even while its AI bridge is offline.
async function refreshApp(id: number) {
  if (!props.lifecycle) return;
  try {
    const next = await withTimeout(props.lifecycle.info(), 10000);
    if (disposed || id !== refreshId) return;
    app.value = next;
    appError.value = '';
  } catch (e) {
    if (!disposed && id === refreshId) {
      app.value = undefined;
      appError.value = settingsError(e, 'load');
    }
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
    const settings = next.ai?.settings;
    if (
      previous?.model !== settings?.model ||
      previous?.effort !== settings?.effort ||
      previous?.speed !== settings?.speed ||
      next.access?.using !== info.value?.access?.using
    )
      chosen = false;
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
function showSaved(what: 'model' | 'way') {
  saved.value = what;
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => (saved.value = ''), 4000);
}
async function action(fn: () => Promise<unknown>, kind: SettingsAction) {
  if (busy.value) return false;
  pending.value = kind;
  error.value = '';
  ++refreshId;
  refreshing = false;
  try {
    await withTimeout(fn());
    chosen = false;
    await refresh();
    return true;
  } catch (e) {
    error.value = settingsError(e, kind);
    chosen = false;
    await refresh();
    return false;
  } finally {
    pending.value = null;
  }
}
/** Save a choice as soon as it is made; the model keeps an effort and a speed it offers. */
async function choose(next: Partial<AISettings>) {
  if (!info.value || locked.value) return;
  if (next.model !== undefined) {
    const offered = models.value.find(m => m.id === next.model);
    if (!offered) return;
    model.value = next.model;
    if (!offered.efforts.includes(effort.value)) effort.value = '';
  }
  if (next.effort !== undefined) effort.value = next.effort;
  if (next.speed !== undefined) speed.value = next.speed;
  const settings: AISettings = {
    model: model.value,
    effort: effort.value,
    speed: speeds.value.value,
  };
  if (!(await action(() => api.saveSettings(settings), 'settings'))) return;
  showSaved('model');
  if (next.model !== undefined)
    session.usage?.event('settings.change', {
      item: 'ai-model',
      model: modelWord(inUse.value, next.model),
    });
  if (next.effort !== undefined)
    session.usage?.event('settings.change', { item: 'ai-effort', effort: codeWord(next.effort) });
  if (next.speed !== undefined)
    session.usage?.event('settings.change', {
      item: 'ai-speed',
      speed: codeWord(next.speed || 'standard'),
    });
}
type WayAction = 'turnOn' | 'cancel' | 'use' | 'remove' | 'openUsage';
async function changeWay(method: WayAction, way: string) {
  const access = props.access;
  if (!access) return;
  confirming.value = '';
  query.value = '';
  const done = await action(() => access[method](way), method === 'openUsage' ? 'usage' : 'access');
  if (!done || method !== 'use') return;
  showSaved('way');
  session.usage?.event('settings.change', { item: 'ai-way', route: codeWord(way) });
}
// The dialog holds the editor and gallery keys while open (holdKeys).
function keys(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    if (confirming.value) confirming.value = '';
    else emit('close');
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
  clearTimeout(savedTimer);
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
        <button class="close" aria-label="Close settings" @click="emit('close')">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div class="body">
        <nav aria-label="Settings sections">
          <button
            v-if="account"
            class="who"
            :class="{ on: pane === 'account' }"
            :aria-current="pane === 'account' ? 'true' : undefined"
            data-testid="settings-account"
            @click="pane = 'account'"
          >
            <span class="avatar" :class="{ in: account.info?.signedIn }" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <circle cx="12" cy="8.5" r="3.5" />
                <path d="M5 19.5c1.2-3.3 3.8-5 7-5s5.8 1.7 7 5" />
              </svg>
            </span>
            <span class="label">
              <b class="as-written">{{
                !account.info
                  ? 'Account'
                  : account.info.signedIn
                    ? account.info.email || 'Signed in'
                    : 'Not signed in'
              }}</b>
              <small class="status" :class="{ on: account.info?.signedIn }">
                <template v-if="account.pending === 'check'"
                  ><ActivityIndicator />Checking account…</template
                >
                <template v-else-if="!account.info">Check account</template>
                <template v-else
                  ><i aria-hidden="true" />{{
                    account.info.signedIn ? 'Signed in' : 'Sign in to share works'
                  }}</template
                >
              </small>
            </span>
          </button>
          <button
            v-for="item in nav"
            :key="item.id"
            class="section"
            :class="{ on: pane === item.id }"
            :aria-current="pane === item.id ? 'true' : undefined"
            :data-testid="`settings-${item.id}`"
            @click="pane = item.id"
          >
            <b>{{ item.label }}</b>
            <small v-for="line in item.sub" :key="line" class="as-written">{{ line }}</small>
            <i v-if="item.id === 'updates' && update?.install" class="dot" aria-hidden="true" />
          </button>
          <p
            v-if="version"
            class="version"
            data-testid="app-version"
            :title="build?.commit ?? undefined"
          >
            den-kit {{ version }}
          </p>
        </nav>
        <div class="pane">
          <template v-if="pane === 'ai'">
            <div class="intro">
              <h3>AI</h3>
              <p v-if="access" class="help">
                Connect one or more services. den-kit uses one of them at a time, and each keeps its
                own model.
              </p>
            </div>
            <p v-if="aiBusy && !configuring" class="note" role="status">
              AI is working on a request. Changes apply from your next request.
              <template v-if="access"
                >You can connect or remove a service when it finishes.</template
              >
            </p>
            <p v-if="info?.ai?.runtime.state === 'setup'" class="note">
              {{ info.ai.runtime.fix }}
            </p>
            <p v-else-if="managed && loading" class="help" role="status">
              <ActivityIndicator />Loading settings…
            </p>
            <p
              v-else-if="pending === 'settings' || pending === 'usage' || pending === 'access'"
              class="help"
              role="status"
            >
              <ActivityIndicator />{{
                pending === 'settings'
                  ? 'Saving settings…'
                  : pending === 'usage'
                    ? 'Opening usage…'
                    : 'Updating connection…'
              }}
            </p>

            <template v-if="access && info?.access">
              <section class="group" aria-labelledby="settings-connected">
                <h4 id="settings-connected">
                  Connected<span class="count">{{ connected.length }}</span>
                  <span v-if="saved === 'way'" class="saved" role="status">Saved</span>
                </h4>
                <p v-if="!connected.length" class="empty">
                  No service connected yet. Connect one below to use the AI.
                </p>
                <section
                  v-for="way in connected"
                  :key="way.id"
                  class="way"
                  :class="{ use: using === way.id, warn: status(way).tone === 'warn' }"
                  :aria-label="way.name"
                >
                  <template v-if="using === way.id">
                    <div class="head">
                      <span class="radio on" aria-hidden="true" />
                      <span class="label">
                        <b class="as-written">{{ way.name }}</b>
                        <small
                          class="status"
                          :class="status(way).tone"
                          :role="status(way).tone === 'warn' ? 'alert' : undefined"
                        >
                          <ActivityIndicator v-if="way.state.is === 'turning-on'" />
                          <i v-else aria-hidden="true" />{{ status(way).text }}
                        </small>
                      </span>
                      <span class="pill">In use</span>
                    </div>
                    <div class="inside">
                      <template v-if="info?.ai">
                        <section class="part" aria-labelledby="settings-model">
                          <h5 id="settings-model">
                            Model
                            <span v-if="saved === 'model'" class="saved" role="status">Saved</span>
                          </h5>
                          <label v-if="models.length > 8" class="search">
                            <span class="vh">Search models</span>
                            <input
                              v-model="query"
                              type="search"
                              :placeholder="`Search ${models.length} models`"
                              autocomplete="off"
                            />
                          </label>
                          <div
                            class="models"
                            role="radiogroup"
                            aria-labelledby="settings-model"
                            data-testid="desktop-model"
                          >
                            <button
                              v-for="m in shownModels"
                              :key="m.id"
                              role="radio"
                              class="choice as-written"
                              :aria-checked="m.id === model"
                              :data-value="m.id"
                              :disabled="locked"
                              @click="choose({ model: m.id })"
                            >
                              <span
                                >{{ m.name
                                }}<small v-if="m.speeds.length"
                                  >{{ m.speeds.map(s => s.name).join(', ') }} replies
                                  available</small
                                ></span
                              >
                            </button>
                            <p v-if="!shownModels.length" class="help">No model matches.</p>
                          </div>
                        </section>
                        <section
                          v-if="efforts.length"
                          class="part"
                          aria-labelledby="settings-thinking"
                        >
                          <h5 id="settings-thinking">Thinking</h5>
                          <p class="help">
                            Higher levels take longer and use more of your allowance. Default leaves
                            it to the model.
                          </p>
                          <div
                            class="segments"
                            role="radiogroup"
                            aria-labelledby="settings-thinking"
                            data-testid="desktop-effort"
                          >
                            <button
                              v-for="e in ['', ...efforts]"
                              :key="e"
                              role="radio"
                              :aria-checked="e === effort"
                              :data-value="e"
                              :disabled="locked"
                              @click="choose({ effort: e })"
                            >
                              {{ e ? effortLabel(e) : 'Default' }}
                            </button>
                          </div>
                        </section>
                        <section v-if="speeds.show" class="part">
                          <label class="switch">
                            <span>
                              <b>{{ speeds.speeds[0]?.name ?? 'Fast' }} replies</b>
                              <small class="help">{{
                                speeds.speeds[0]?.description ??
                                `${current?.name ?? 'This model'} has only the standard speed.`
                              }}</small>
                            </span>
                            <input
                              type="checkbox"
                              data-testid="desktop-speed"
                              :checked="speeds.value !== ''"
                              :disabled="locked || !speeds.speeds.length"
                              @change="
                                choose({
                                  speed: ($event.target as HTMLInputElement).checked
                                    ? speeds.speeds[0]!.id
                                    : '',
                                })
                              "
                            />
                          </label>
                        </section>
                      </template>
                      <div class="foot">
                        <p v-if="plan" class="help">
                          {{ plan.name
                          }}<template v-if="plan.rateLimit">
                            · {{ plan.rateLimit.usedPercent }}% used<template
                              v-if="plan.rateLimit.resetsAt"
                            >
                              · Resets
                              {{ new Date(plan.rateLimit.resetsAt * 1000).toLocaleString() }}
                            </template>
                          </template>
                        </p>
                        <div
                          v-if="plan?.rateLimit"
                          class="meter"
                          role="img"
                          :aria-label="`${plan.rateLimit.usedPercent}% used`"
                        >
                          <i :style="{ width: plan.rateLimit.usedPercent + '%' }" />
                        </div>
                        <p v-if="way.note" class="help">{{ way.note }}</p>
                        <div v-if="way.state.is === 'turning-on'" class="actions">
                          <button
                            :disabled="busy || way.state.step === 'canceling'"
                            @click="changeWay('cancel', way.id)"
                          >
                            Cancel
                          </button>
                        </div>
                        <div v-else class="actions">
                          <button
                            v-if="way.usage"
                            :disabled="busy"
                            @click="changeWay('openUsage', way.id)"
                          >
                            Manage usage
                          </button>
                          <button
                            v-if="way.kind === 'sign-in'"
                            :disabled="holding"
                            @click="changeWay('turnOn', way.id)"
                          >
                            Choose account
                          </button>
                          <button class="remove" :disabled="holding" @click="confirming = way.id">
                            Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  </template>
                  <div v-else class="row">
                    <button
                      class="pick"
                      role="radio"
                      aria-checked="false"
                      :disabled="busy"
                      @click="changeWay('use', way.id)"
                    >
                      <span class="radio" aria-hidden="true" />
                      <span class="label">
                        <b class="as-written">{{ way.name }}</b>
                        <small
                          class="status"
                          :class="status(way).tone"
                          :role="status(way).tone === 'warn' ? 'alert' : undefined"
                        >
                          <ActivityIndicator v-if="way.state.is === 'turning-on'" />
                          <i v-else aria-hidden="true" />{{ status(way).text }}
                        </small>
                        <small v-if="way.choice" class="as-written">{{
                          choiceText(way.choice)
                        }}</small>
                      </span>
                      <span class="go">Use</span>
                    </button>
                    <button
                      v-if="way.kind === 'sign-in' && status(way).tone === 'warn'"
                      :disabled="holding"
                      @click="changeWay('turnOn', way.id)"
                    >
                      Sign in again
                    </button>
                    <button class="remove" :disabled="holding" @click="confirming = way.id">
                      Remove
                    </button>
                  </div>
                  <div v-if="confirming === way.id" class="confirm" role="group">
                    <p>
                      <b>Remove {{ way.name }}?</b>
                      {{
                        way.kind === 'key'
                          ? 'You will need to enter the key again to use it.'
                          : way.kind === 'local'
                            ? 'You can turn it on again at any time.'
                            : 'You will need to sign in again to use it.'
                      }}
                    </p>
                    <div class="actions">
                      <button class="danger" @click="changeWay('remove', way.id)">Remove</button>
                      <button @click="confirming = ''">Keep</button>
                    </div>
                  </div>
                </section>
              </section>
              <section v-if="others.length" class="group" aria-labelledby="settings-others">
                <h4 id="settings-others">
                  Not connected<span class="count light">{{ others.length }}</span>
                </h4>
                <p class="help">Connect another service to switch to it here.</p>
                <section v-for="way in others" :key="way.id" class="offer" :aria-label="way.name">
                  <span class="label">
                    <b class="as-written">{{ way.name }}</b>
                    <small
                      v-if="way.state.is !== 'off'"
                      class="status"
                      :class="status(way).tone"
                      :role="way.state.is === 'error' ? 'alert' : 'status'"
                    >
                      <ActivityIndicator v-if="way.state.is === 'turning-on'" />
                      <i v-else aria-hidden="true" />{{ status(way).text }}
                    </small>
                    <small v-if="way.note" class="help">{{ way.note }}</small>
                  </span>
                  <button
                    v-if="way.state.is === 'turning-on'"
                    :disabled="busy || way.state.step === 'canceling'"
                    @click="changeWay('cancel', way.id)"
                  >
                    Cancel
                  </button>
                  <button
                    v-else
                    :class="{ primary: !connected.length && way.kind === 'sign-in' }"
                    :disabled="holding"
                    @click="changeWay('turnOn', way.id)"
                  >
                    {{ way.enableLabel ?? 'Turn on' }}
                  </button>
                </section>
              </section>
            </template>

            <section v-else-if="info?.ai" class="group" aria-labelledby="settings-model">
              <h4 id="settings-model">
                Model <span v-if="saved === 'model'" class="saved" role="status">Saved</span>
              </h4>
              <p v-if="plan" class="help">{{ plan.name }}</p>
              <div
                class="models"
                role="radiogroup"
                aria-labelledby="settings-model"
                data-testid="desktop-model"
              >
                <button
                  v-for="m in shownModels"
                  :key="m.id"
                  role="radio"
                  class="choice as-written"
                  :aria-checked="m.id === model"
                  :data-value="m.id"
                  :disabled="locked"
                  @click="choose({ model: m.id })"
                >
                  <span
                    >{{ m.name
                    }}<small v-if="m.speeds.length"
                      >{{ m.speeds.map(s => s.name).join(', ') }} replies available</small
                    ></span
                  >
                </button>
              </div>
              <template v-if="efforts.length">
                <h5 id="settings-thinking">Thinking</h5>
                <div
                  class="segments"
                  role="radiogroup"
                  aria-labelledby="settings-thinking"
                  data-testid="desktop-effort"
                >
                  <button
                    v-for="e in ['', ...efforts]"
                    :key="e"
                    role="radio"
                    :aria-checked="e === effort"
                    :data-value="e"
                    :disabled="locked"
                    @click="choose({ effort: e })"
                  >
                    {{ e ? effortLabel(e) : 'Default' }}
                  </button>
                </div>
              </template>
              <label v-if="speeds.show" class="switch">
                <span>
                  <b>{{ speeds.speeds[0]?.name ?? 'Fast' }} replies</b>
                  <small class="help">{{
                    speeds.speeds[0]?.description ??
                    `${current?.name ?? 'This model'} has only the standard speed.`
                  }}</small>
                </span>
                <input
                  type="checkbox"
                  data-testid="desktop-speed"
                  :checked="speeds.value !== ''"
                  :disabled="locked || !speeds.speeds.length"
                  @change="
                    choose({
                      speed: ($event.target as HTMLInputElement).checked
                        ? speeds.speeds[0]!.id
                        : '',
                    })
                  "
                />
              </label>
              <p v-if="info.ai.note" class="help" data-testid="settings-note">
                {{ info.ai.note }}
              </p>
            </section>
          </template>

          <template v-else-if="pane === 'look'">
            <div class="intro">
              <h3>Appearance</h3>
              <p class="help">
                The theme changes how den-kit looks. Each work's plugin screen keeps its own look.
              </p>
            </div>
            <div class="themes" role="radiogroup" aria-label="Theme" data-testid="settings-theme">
              <button
                v-for="t in THEMES"
                :key="t.id"
                role="radio"
                :aria-checked="t.id === themeId"
                :data-value="t.id"
                @click="chooseTheme(t.id)"
              >
                <span class="sample" v-bind="themeSample(t.id)" aria-hidden="true">
                  <i class="panel" /><i class="block source" /><i class="block envelope" /><i
                    class="mark"
                  />
                </span>
                <span>{{ t.name }}</span>
              </button>
            </div>
          </template>

          <template v-else-if="pane === 'sound'">
            <div class="intro">
              <h3>Sound</h3>
              <p class="help">Both are on by default. Turn one off when you need the raw signal.</p>
            </div>
            <label class="switch">
              <span>
                <b>Clip output at ±0.98</b>
                <small class="help">Keeps the output inside ±0.98.</small>
              </span>
              <input
                type="checkbox"
                :checked="output.clip"
                @change="setOutput('clip', ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <label class="switch">
              <span>
                <b>Mute runaway sound</b>
                <small class="help"
                  >Mute and reset the patch if a sample is invalid or its magnitude exceeds
                  64.</small
                >
              </span>
              <input
                type="checkbox"
                :checked="output.mute"
                @change="setOutput('mute', ($event.target as HTMLInputElement).checked)"
              />
            </label>
          </template>

          <template v-else-if="pane === 'data' && data && dataKinds">
            <div class="intro">
              <h3>Data</h3>
              <p class="help">
                Choose what den-kit may send to
                <span class="as-written">{{ data.consent.receiver }}</span
                >. It sends nothing you have not turned on.
                <a
                  :href="data.consent.policy"
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="settings-data-policy"
                  @click="session.usage?.event('link.open', { link: 'data-policy' })"
                  >Privacy policy</a
                >
              </p>
            </div>
            <p v-if="data.unread" class="error" role="alert">
              den-kit could not confirm your choice. Reopen den-kit and check Settings → Data.
            </p>
            <template v-else-if="data.state">
              <p
                v-if="dataAnswer?.pending"
                class="note"
                role="status"
                data-testid="settings-data-pending"
              >
                Your changes apply here. Your account hasn’t confirmed them yet.
              </p>
              <template v-else-if="dataAnswer?.checking">
                <p
                  v-if="showDataCheck"
                  class="note"
                  role="status"
                  data-testid="settings-data-checking"
                >
                  These switches show what this device can send. den-kit hasn’t confirmed your
                  account settings yet.
                </p>
              </template>
              <div
                v-else-if="dataAnswer?.localOff?.length"
                class="note group"
                data-testid="settings-data-local"
              >
                <p>
                  Your account still allows {{ dataBegun(dataAnswer.localOff) }}. This device keeps
                  {{ dataAnswer.localOff.includes('crashes') ? 'them' : 'it' }} off.
                </p>
                <div v-if="data.canApplyLocalOff" class="actions">
                  <button
                    data-testid="settings-data-apply-local-off"
                    :disabled="data.busy"
                    @click="data.applyLocalOff()"
                  >
                    Turn off for my account
                  </button>
                  <small v-if="dataAnswer.localOff.includes('usage')" class="help">
                    This deletes usage data already sent.
                  </small>
                </div>
              </div>
              <p
                v-else-if="dataAnswer?.of === 'account'"
                class="note"
                data-testid="settings-data-account"
              >
                These switches match your account settings.
              </p>
              <div>
                <div v-for="kind in data.consent.kinds" :key="kind" class="switch">
                  <span>
                    <label :for="`settings-data-${kind}`">
                      <b>
                        {{ dataKinds[kind].title }}
                        <small
                          v-if="dataAnswer?.localOff?.includes(kind)"
                          class="local-off"
                          :data-testid="`settings-data-local-${kind}`"
                          >Off on this device</small
                        >
                      </b>
                      <small class="help">{{ dataKinds[kind].detail }}</small>
                    </label>
                    <a
                      v-if="kind === 'usage'"
                      :href="data.consent.list"
                      target="_blank"
                      rel="noopener noreferrer"
                      @click="session.usage?.event('link.open', { link: 'data-list' })"
                      >See everything that is sent</a
                    >
                  </span>
                  <input
                    :id="`settings-data-${kind}`"
                    type="checkbox"
                    :checked="choice[kind]"
                    :disabled="data.busy"
                    :data-testid="`settings-data-${kind}`"
                    @change="setData(kind, $event.target as HTMLInputElement)"
                  />
                </div>
              </div>
              <p v-if="data.busy" class="help" role="status">
                <ActivityIndicator />Saving your choice…
              </p>
              <p v-else-if="data.failed" class="error" role="alert">
                den-kit could not keep this choice. Try again.
              </p>
              <div v-if="install" class="card">
                <span class="label">
                  <b>Your ID</b>
                  <code class="install as-written" data-testid="settings-install-id">{{
                    install
                  }}</code>
                  <small class="help">
                    To ask for a copy of your data, write to
                    <span class="contact as-written">{{ data.consent.contact }}</span> with this ID.
                  </small>
                </span>
                <div class="actions">
                  <span v-if="copied === 'done'" class="saved" role="status">Copied</span>
                  <button data-testid="settings-install-copy" @click="copyId">Copy ID</button>
                </div>
              </div>
              <p v-if="copied === 'failed'" class="error" role="alert">
                Could not copy the ID. Select it and copy it.
              </p>
              <p
                v-if="
                  data.consent.kinds.includes('usage') &&
                  !(data.canApplyLocalOff && dataAnswer?.localOff?.includes('usage'))
                "
                class="help"
              >
                Turning off Usage data deletes the usage data already sent.
              </p>
            </template>
            <p v-else class="help" role="status"><ActivityIndicator />Loading…</p>
          </template>

          <template v-else-if="pane === 'account' && account">
            <div class="intro">
              <h3>Account</h3>
              <p class="help">
                Your account is for sharing works by link and for sending feedback. You can make and
                save works without signing in.
              </p>
            </div>
            <p v-if="account.error" class="error" role="alert">{{ account.error }}</p>
            <p v-if="data?.state?.unconfirmed" class="error" role="alert">{{ DATA_UNCONFIRMED }}</p>
            <div class="card">
              <span class="avatar" :class="{ in: account.info?.signedIn }" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <circle cx="12" cy="8.5" r="3.5" />
                  <path d="M5 19.5c1.2-3.3 3.8-5 7-5s5.8 1.7 7 5" />
                </svg>
              </span>
              <span class="label">
                <template v-if="account.info?.signedIn">
                  <b class="account-email as-written" role="status">
                    <template v-if="account.info.email">
                      Signed in as {{ account.info.email }}
                    </template>
                    <template v-else>Signed in</template>
                  </b>
                </template>
                <b v-else-if="account.info">Not signed in</b>
                <small v-if="account.pending === 'sign-in'" role="status" class="help"
                  ><ActivityIndicator />Continue in your browser.</small
                >
                <small v-else-if="account.pending === 'cancel'" role="status" class="help"
                  ><ActivityIndicator />Canceling…</small
                >
                <small v-else-if="account.pending === 'sign-out'" role="status" class="help"
                  ><ActivityIndicator />Signing out…</small
                >
                <small v-else-if="account.pending === 'check'" role="status" class="help"
                  ><ActivityIndicator />Checking account…</small
                >
              </span>
              <div class="actions">
                <button v-if="account.pending === 'sign-in'" @click="account.run('cancel')">
                  Cancel
                </button>
                <template v-else-if="!account.pending">
                  <button v-if="!account.info" @click="account.run('check')">Try again</button>
                  <button v-else-if="account.info.signedIn" @click="account.run('sign-out')">
                    Sign out
                  </button>
                  <button v-else class="primary" @click="account.run('sign-in')">
                    Sign in with Google
                  </button>
                </template>
              </div>
            </div>
            <p v-if="hasAI" class="help">
              Signing in to a service for the AI, such as ChatGPT, is separate. It is under AI, with
              each service.
            </p>
          </template>

          <template v-else-if="pane === 'updates'">
            <div class="intro"><h3>Updates</h3></div>
            <p v-if="pending === 'update-install'" role="status">
              <ActivityIndicator />Preparing to restart…
            </p>
            <p v-else-if="pending === 'update-check' && !error && update?.check" role="status">
              <ActivityIndicator />Checking for updates…
            </p>
            <p
              v-else-if="update"
              data-testid="desktop-update"
              :role="app?.update.state === 'error' ? 'alert' : 'status'"
              :class="{ error: app?.update.state === 'error' }"
            >
              <ActivityIndicator
                v-if="app && ['checking', 'downloading', 'preparing'].includes(app.update.state)"
              />{{ update.text }}
            </p>
            <p v-else-if="loading" class="help" role="status"><ActivityIndicator />Loading…</p>
            <div v-if="update?.install || update?.check" class="actions">
              <button
                v-if="update.install"
                class="primary"
                :disabled="loading || holding"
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
            <p v-if="update?.install && configuring" class="help">
              Finish or cancel setup before restarting.
            </p>
            <p v-else-if="update?.install && aiBusy" class="help">
              You can restart when the current AI request finishes. Your work is saved before
              den-kit restarts.
            </p>
            <p v-else-if="update?.install" class="help">
              Your work is saved before den-kit restarts.
            </p>
          </template>

          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <p v-if="pane === 'ai' && loadError" class="error" role="alert">{{ loadError }}</p>
          <p v-if="pane === 'updates' && appError" class="error" role="alert">{{ appError }}</p>
        </div>
      </div>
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
  container: settings / inline-size;
  display: flex;
  flex-direction: column;
  width: min(940px, 100%);
  height: min(680px, 90vh);
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  color: var(--text-primary);
  box-shadow: var(--shadow-dialog);
  overflow: hidden;
}
.desktop-settings:focus {
  outline: none;
}
header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 10px 10px 24px;
  border-bottom: 1px solid var(--line-subtle);
}
h2 {
  margin: 0;
  font-size: 20px;
}
h3 {
  margin: 0;
  font-size: 24px;
  line-height: 1.2;
}
h4 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
}
h5 {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}
p {
  margin: 0;
  line-height: 1.55;
  font-size: 14px;
}
.help {
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.5;
}
.vh {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
}
button {
  border: var(--button-line);
  background: var(--button-fill);
  color: inherit;
  border-radius: var(--radius-control);
  padding: 7px 12px;
  min-height: 34px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
button:hover:not(:disabled) {
  background: var(--app-field);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--text-on-accent);
}
button.remove {
  border-color: transparent;
  color: var(--state-danger);
}
button.danger {
  background: var(--state-danger);
  border-color: var(--state-danger);
  color: var(--text-on-accent);
}
.close {
  border: 0;
  width: 40px;
  height: 40px;
  padding: 0;
  display: grid;
  place-items: center;
}
.body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
}
nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
  border-right: 1px solid var(--line-subtle);
  overflow: auto;
}
nav button {
  position: relative;
  display: grid;
  gap: 2px;
  text-align: left;
  border: 0;
  padding: 10px 12px;
  font-size: 15px;
  font-weight: 500;
  min-width: 0;
}
nav button small {
  font-size: 13px;
  font-weight: 400;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
nav button b {
  font-weight: 600;
}
nav button.on,
nav button.on:hover:not(:disabled) {
  background: var(--ink);
  color: var(--text-on-ink);
}
nav button.on small {
  color: var(--text-on-ink);
}
nav .who {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-bottom: 12px;
  margin-bottom: 6px;
  border-bottom: 1px solid var(--line-subtle);
}
.label {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.label b {
  overflow: hidden;
  text-overflow: ellipsis;
}
.avatar {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  border: 1.5px dashed currentColor;
}
.avatar.in {
  border: 0;
  background: var(--accent);
  color: var(--text-on-accent);
}
.status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.status i {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
}
.status.on {
  color: inherit;
}
.status.on i {
  background: var(--state-ok);
  border-color: var(--state-ok);
}
.status.warn {
  color: var(--state-warn);
  font-weight: 600;
}
.status.warn i {
  background: var(--state-warn);
  border-color: var(--state-warn);
}
nav button.on .status,
.use .head .status {
  color: var(--text-on-ink);
}
.dot {
  position: absolute;
  top: 14px;
  right: 12px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
}
.version {
  margin-top: auto;
  padding: 10px 12px 2px;
  font-size: 12px;
  color: var(--text-muted);
  user-select: text;
}
.pane {
  overflow: auto;
  padding: 24px 28px 32px;
  display: grid;
  gap: 18px;
  align-content: start;
}
.intro {
  display: grid;
  gap: 6px;
}
.note {
  background: var(--app-field);
  border-radius: var(--radius-control);
  padding: 10px 12px;
}
.group {
  display: grid;
  gap: 10px;
}
.count {
  display: inline-grid;
  place-items: center;
  min-width: 24px;
  height: 22px;
  padding: 0 6px;
  border-radius: var(--radius-control);
  background: var(--ink);
  color: var(--text-on-ink);
  font-size: 13px;
}
.count.light {
  background: var(--app-field);
  color: var(--text-primary);
}
.saved {
  color: var(--state-ok);
  font-size: 13px;
  font-weight: 600;
}
.empty {
  padding: 14px 16px;
  border: 1.5px dashed var(--line-strong);
  border-radius: var(--radius-panel);
}
.way {
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  overflow: hidden;
}
.way.use {
  border: 1.5px solid var(--ink);
}
.way.warn {
  border: 1.5px solid var(--state-warn);
}
.radio {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1.5px solid currentColor;
  display: grid;
  place-items: center;
}
.radio.on::after {
  content: '';
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: currentColor;
}
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
  background: var(--ink);
  color: var(--text-on-ink);
}
.head b {
  font-size: 16px;
}
.pill {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--radius-control);
  background: var(--accent);
  color: var(--text-on-accent);
  font-size: 13px;
  font-weight: 700;
}
.inside {
  display: grid;
  gap: 20px;
  padding: 18px 18px 18px 48px;
}
.part {
  display: grid;
  gap: 8px;
}
.foot {
  display: grid;
  gap: 8px;
  border-top: 1px solid var(--line-subtle);
  padding-top: 14px;
}
.meter {
  height: 8px;
  border-radius: var(--radius-control);
  background: var(--line-subtle);
  overflow: hidden;
}
.meter i {
  display: block;
  height: 100%;
  background: var(--accent);
}
.row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 10px;
}
.pick {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  border: 0;
  padding: 12px 14px;
  text-align: left;
  font-weight: 400;
  min-width: 0;
}
.pick b {
  font-size: 15px;
  font-weight: 700;
}
.pick small:not(.status) {
  font-size: 13px;
}
.go {
  border: var(--button-line);
  border-radius: var(--radius-control);
  padding: 6px 12px;
  font-weight: 600;
}
.confirm {
  margin: 0 14px 14px;
  padding: 12px 14px;
  border: var(--button-line);
  border-radius: var(--radius-control);
  display: grid;
  gap: 10px;
}
.use .confirm {
  margin: 0 18px 18px 48px;
}
.offer {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 12px 10px 16px;
  border-radius: var(--radius-control);
  background: var(--app-field);
}
.offer b {
  font-size: 15px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.search {
  display: flex;
  background: var(--field-fill);
  border: var(--field-line);
  border-radius: var(--radius-control);
}
.search input {
  flex: 1;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 14px;
  padding: 9px 12px;
}
.models {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 6px;
  max-height: 268px;
  overflow: auto;
  padding: 2px;
}
.choice {
  text-align: left;
  font-weight: 500;
  font-size: 14px;
  border: 1px solid var(--line-subtle);
  padding: 9px 12px;
  min-height: 44px;
}
.choice small {
  display: block;
  font-size: 12px;
  font-weight: 400;
  margin-top: 2px;
}
.choice[aria-checked='true'],
.choice[aria-checked='true']:hover:not(:disabled) {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--text-on-accent);
  font-weight: 600;
}
.segments {
  display: inline-grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(max-content, 1fr);
  justify-self: start;
  max-width: 100%;
  overflow-x: auto;
  border: var(--button-line);
  border-radius: var(--radius-control);
}
.segments button {
  border: 0;
  border-left: var(--button-line);
  border-radius: 0;
  padding: 8px 14px;
  font-size: 14px;
}
.segments button:first-child {
  border-left: 0;
}
.segments button[aria-checked='true'],
.segments button[aria-checked='true']:hover:not(:disabled) {
  background: var(--ink);
  color: var(--text-on-ink);
}
.switch {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  cursor: pointer;
}
.switch + .switch {
  border-top: 1px solid var(--line-subtle);
}
div.switch {
  cursor: default;
}
.switch label {
  display: grid;
  gap: 2px;
  cursor: pointer;
}
.switch a {
  justify-self: start;
  font-size: 13px;
}
.switch a,
.intro a {
  color: var(--accent-text);
}
.switch a:focus-visible,
.intro a:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.install,
.contact {
  overflow-wrap: anywhere;
  user-select: text;
}
.install {
  font-family: var(--font-mono);
  font-size: 13px;
}
.switch > span {
  display: grid;
  gap: 2px;
}
.switch b {
  font-size: 15px;
  font-weight: 600;
}
.local-off {
  display: inline-block;
  margin-inline-start: 6px;
  color: var(--accent-text);
  font-size: 13px;
}
.switch input {
  appearance: none;
  flex: none;
  position: relative;
  width: 46px;
  height: 26px;
  margin: 0;
  border: var(--button-line);
  border-radius: var(--radius-control);
  background: var(--app-field);
  cursor: pointer;
}
.switch input::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: calc(var(--radius-control) / 2);
  background: var(--ink);
  transition: transform 0.15s;
}
.switch input:checked {
  background: var(--accent);
  border-color: var(--accent);
}
.switch input:checked::after {
  transform: translateX(20px);
  background: var(--text-on-accent);
}
.switch input:disabled {
  opacity: 0.45;
  cursor: default;
}
.themes {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.themes button {
  display: grid;
  gap: 8px;
  padding: 8px;
  border: 1.5px solid var(--line-subtle);
  text-align: left;
  font-weight: 500;
}
.themes button[aria-checked='true'] {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1.5px var(--accent);
}
.sample {
  position: relative;
  display: block;
  height: 84px;
  overflow: hidden;
  background: var(--app-canvas);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
}
.sample i {
  position: absolute;
}
.sample .panel {
  right: 0;
  top: 0;
  bottom: 0;
  width: 26%;
  background: var(--app-chrome);
  border-left: 1px solid var(--line-subtle);
}
.sample .block {
  height: 24%;
  border-radius: var(--radius-module);
}
.sample .source {
  left: 10%;
  top: 22%;
  width: 26%;
  background: var(--cat-source);
}
.sample .envelope {
  left: 40%;
  top: 56%;
  width: 22%;
  background: var(--cat-envelope);
}
.sample .mark {
  left: 10%;
  top: 62%;
  width: 8%;
  height: 16%;
  border-radius: var(--radius-control);
  background: var(--accent);
}
.card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 16px;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
}
.account-email {
  overflow-wrap: anywhere;
  user-select: text;
}
.error {
  color: var(--state-danger);
}
@media (prefers-reduced-motion: reduce) {
  .switch input::after {
    transition: none;
  }
}
@container settings (max-width: 680px) {
  .body {
    grid-template-columns: 1fr;
    grid-template-rows: auto minmax(0, 1fr);
  }
  nav {
    flex-direction: row;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--line-subtle);
    padding: 8px;
  }
  nav button {
    flex: none;
  }
  nav button small,
  nav .who .label,
  .dot,
  .version {
    display: none;
  }
  nav .who {
    border-bottom: 0;
    margin: 0;
    padding: 6px 10px;
  }
  .themes {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .inside,
  .use .confirm {
    padding-left: 18px;
    margin-left: 18px;
  }
  .inside {
    margin-left: 0;
  }
}
</style>
