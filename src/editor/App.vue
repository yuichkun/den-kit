<script setup lang="ts">
// den-kit's shell: the toolbar, the Sound, UI and Code views, the
// inspector and assets, the AI panel, the keyboard bar, the dialogs and the app's shortcuts.
import { computed, onBeforeUnmount, onMounted, provide, ref, watch, watchEffect } from 'vue';
import { VIEW_LABELS, type SeenView } from '../ai/seeing.ts';
import { SESSION } from './context.ts';
import { POD } from '../screen/code-frames.ts';
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { KitSession, MY_PARTS_KEY, type AutosaveCopy } from './session.ts';
import { workFileName } from '../work/work-file.ts';
import { saveFile } from './save-file.ts';
import RecordMenu from './RecordMenu.vue';
import type { ColourPreview } from './plugin/colour-preview.ts';
import { COST_LIMITS, formatCpu } from '../work/cost.ts';
import SoundView from './SoundView.vue';
import UIView from './UIView.vue';
import CodeView from './CodeView.vue';
import Inspector from './Inspector.vue';
import Sidebar from './Sidebar.vue';
import { assetDragging } from './asset-drag.ts';
import KeyboardBar from './KeyboardBar.vue';
import CodeboxEditor from './CodeboxEditor.vue';
import AiPanel from './AiPanel.vue';
import StartOverlay from './StartOverlay.vue';
import StartScreen from './StartScreen.vue';
import PluginInspector from './plugin/PluginInspector.vue';
import CanvasEditor from './plugin/CanvasEditor.vue';
import Settings, { type SettingsSection } from './Settings.vue';
import ShareDialog from './ShareDialog.vue';
import FeedbackCard from './FeedbackCard.vue';
import OpenDialog from './OpenDialog.vue';
import DataConsent from './DataConsent.vue';
import DataNotice from './DataNotice.vue';
import { accountSettings } from './account-settings.ts';
import { dataConsent } from './data-consent.ts';
import { openedFiles } from './opened-files.ts';
import { codeEditorOpen, composing } from './keys.ts';
import type { OpenedFile } from '../host/index.ts';

const props = defineProps<{
  session: KitSession;
  /** No work could be restored: open on the start screen. */ firstRun?: boolean;
}>();
const session = props.session;
/** Names a shortcut with the host's names of the keys (src/host/keys.ts). */
const keyName = (shortcut: string) => session.keys.name(shortcut);
provide(SESSION, session);
// Code parts on any plugin drawn in the editor come from the work's pod (through the host's sandbox when it has one).
provide(POD, session.codeParts?.source ?? null);
const view = ref<SeenView>('sound');
const codeView = ref<InstanceType<typeof CodeView> | null>(null);
session.canLeave = () => codeView.value?.canLeave() ?? true;
const codeStatus = computed(() => {
  const state = session.pod?.status.value.is;
  if (!state || state === 'ready' || state === 'off') return;
  if (state === 'unavailable' && !session.pod?.available) return;
  return state === 'failed' || state === 'unavailable'
    ? 'Code tools need attention'
    : 'Preparing code tools';
});
/** Leaving Code unmounts the editor and its unkept draft. */
function switchView(next: typeof view.value) {
  if (next !== view.value && !session.canLeave()) return false;
  view.value = next;
  return true;
}
/** A file of the screen project to open in the Code view. */
const codeFile = ref<string | null>(null);
function openCode(path?: string) {
  if (path) codeFile.value = path;
  view.value = 'code';
}
const uiEdit = ref(false);
/**
 * A video of the plugin screen alone is being recorded: the UI view stays drawn, under another view when
 * one is shown, and stays in Play, so that the video shows the plugin as it is played.
 */
const recordingUI = computed(() => {
  const recording = session.recorder.state.value;
  return recording.is !== 'idle' && recording.target === 'ui';
});
function setEdit(on: boolean) {
  uiEdit.value = on && !recordingUI.value;
}
watch(recordingUI, () => setEdit(uiEdit.value));
const focusMode = ref(false);
watchEffect(() => {
  props.session.screenFocus.value = view.value === 'ui' && uiEdit.value;
});
const editing = ref<string | null>(null);
const editingCanvas = ref<string | null>(null);
const uiView = ref<InstanceType<typeof UIView> | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const menu = ref(false);
const name = ref(session.doc.value.name);
watch(
  () => session.doc.value.name,
  n => {
    name.value = n;
  },
);
const starting = ref(!!props.firstRun);
// Keep the first choice while the page is still open, even when it reloads straight away.
if (props.firstRun)
  watch(starting, () => session.beginAutosave({ immediate: true }), { once: true });
// The start screen says it replaces the patch, except on the first launch, before anything was made.
const newAsked = ref(false);
watchEffect(() => {
  session.startShown.value = starting.value ? { first: !newAsked.value } : null;
});
// The first start screen keeps the recovery notice in view. Don't repeat it as a toast.
const recovery = computed(() => (props.firstRun ? session.autosaveRecovery.value : null));
const toasts = computed(() =>
  session.toasts.value.filter(t => !recovery.value || t.recordKey !== recovery.value.key),
);
// Keep a sign-in in progress when the person closes either dialog to keep playing.
const withAccount = session.feature('account');
const hostAccount = withAccount.is === 'available' ? withAccount.account : null;
const account = hostAccount
  ? accountSettings(hostAccount, (state, from) =>
      session.usage?.event('account.state', { state, for: from }),
    )
  : null;
const withAI = session.feature('ai');
const aiSettings = withAI.is === 'available' ? withAI.ai.settings : null;
const connections = session.feature('aiConnections');
const access = connections.is === 'available' ? connections.aiAccess : null;
/** What den-kit says in the AI's place where the host says why it has none. */
const noAI = withAI.is === 'unavailable' ? withAI.says : null;
const entrance = ref<HTMLElement | null>(null);
const app = session.feature('app');
const lifecycle = app.is === 'available' ? app.lifecycle : null;
const settingsOpen = ref(false);
/** The section Settings opens on: AI unless something asked for another. */
const settingsSection = ref<SettingsSection | undefined>();
const shareOpen = ref(false);
/** A work file that the person opens with den-kit from their system. */
const opened = openedFiles(session, {
  replaces: () => !starting.value || newAsked.value,
  async open(file) {
    settingsOpen.value = shareOpen.value = false;
    if (await importFile(file)) starting.value = false;
  },
});
/** The question whether it replaces the work, while den-kit asks it. */
const replacing = computed(() => (opened.state.value.is === 'asking' ? opened.state.value : null));
const openDialog = ref<InstanceType<typeof OpenDialog> | null>(null);
const stopHost: Array<() => void> = [];
const openSettings = (section?: SettingsSection | Event) => {
  if (shareOpen.value || replacing.value) return;
  settingsSection.value = typeof section === 'string' ? section : undefined;
  settingsOpen.value = true;
};
function openShare() {
  if (!hostAccount || session.importing.value || starting.value || settingsOpen.value) return;
  menu.value = false;
  shareOpen.value = true;
}
// The feedback form shows beside the work: the patch, the plugin and the AI stay in use.
const feedback = session.feedback;
function openFeedback() {
  if (!starting.value) void feedback?.open();
}
function toggleFeedback() {
  if (feedback?.state.value.is === 'closed') openFeedback();
  else feedback?.close();
}
// What den-kit may send. A window that was refused its work asks nothing of the host.
const sending = session.feature('sendingData');
/** Where the person can write to the people who run this den-kit, where the deployment names an address. */
const contact = sending.is === 'available' ? sending.consent.contact : null;
const data =
  sending.is === 'available' && !session.refused.value ? dataConsent(sending.consent) : null;
if (data) stopHost.push(data.stop);
/** Dismiss the question after a failed or unconfirmed choice. */
const unkept = ref(false);
/** The question waits for a dialog the person has open, and for a file they open with den-kit. */
const asking = computed(
  () =>
    data?.state?.is === 'asking' &&
    !unkept.value &&
    !settingsOpen.value &&
    !shareOpen.value &&
    opened.state.value.is === 'none',
);
/** What this device began to send because the person's account allows it, until they have seen it. */
const begun = computed(() => (data?.state?.is === 'answered' ? data.state.untold : []));
function answerUnkept() {
  unkept.value = true;
  session.toast(
    'error',
    data?.unread
      ? 'den-kit could not confirm your choice. Reopen den-kit and check Settings → Data.'
      : 'den-kit could not keep your answer, so it sends nothing. It asks again the next time it opens.',
  );
}
function settingsForData() {
  void data?.told();
  openSettings('data');
}
/** Version of a downloaded update waiting to be installed; Settings offers the restart. */
const updateReady = ref<string | null>(null);
async function refreshUpdate() {
  try {
    const update = (await lifecycle!.info()).update;
    updateReady.value = update?.state === 'ready' ? update.version : null;
  } catch {
    /* the next update event or Settings shows the state */
  }
}
// ---- the inspector, AI panel and keyboard bar -----------------------------------------
const stored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const store = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
};
const aiOpen = ref(stored('den-kit:ai-open') !== '0');
const aiWidth = ref(Math.min(720, Math.max(320, Number(stored('den-kit:ai-width')) || 400)));
watch(aiOpen, open => store('den-kit:ai-open', open ? '1' : '0'));
const keyboardOpen = ref(stored('den-kit:keyboard-open') !== '0');
watch(keyboardOpen, open => store('den-kit:keyboard-open', open ? '1' : '0'));
const ai = ref<InstanceType<typeof AiPanel> | null>(null);
const aiBusy = computed(() => session.llm?.busy.value ?? false);
const windowWidth = ref(window.innerWidth);
const onResize = () => {
  windowWidth.value = window.innerWidth;
};
// Reserve room for the palette's categories and two tiles between the docked panels.
const INSPECTOR_DEFAULT = parseFloat(
  getComputedStyle(document.documentElement).getPropertyValue('--inspector-w'),
);
const INSPECTOR_MIN = 270;
const CENTER_MIN_WIDTH = 520;
const DOCK_MIN_WIDTH = 300;
const inspectorOpen = ref(stored('den-kit:inspector-open') !== '0');
const limitInspector = (width: number) => Math.max(INSPECTOR_MIN, Math.min(600, width));
const preferredWidth = ref(
  limitInspector(Number(stored('den-kit:inspector-width')) || INSPECTOR_DEFAULT),
);
// Code has only a rail, with Assets over the files.
const inCode = computed(() => view.value === 'code');
const inspectorOver = computed(
  () => inCode.value || windowWidth.value < INSPECTOR_MIN + CENTER_MIN_WIDTH,
);
const selectedTab = ref<'inspector' | 'assets'>('inspector');
const inspectorOverOpen = ref(false);
watch(inspectorOpen, open => store('den-kit:inspector-open', open ? '1' : '0'));
let codeFocus: HTMLElement | null = null;
watch([inspectorOver, inCode], () => {
  inspectorOverOpen.value = false;
  codeFocus = null;
});
const canToggleInspector = computed(() => !focusMode.value && !inCode.value);
const panelShown = computed(
  () => !focusMode.value && (inspectorOver.value ? inspectorOverOpen.value : inspectorOpen.value),
);
const activeTab = computed(() => {
  if (!panelShown.value) return null;
  return inCode.value ? 'assets' : selectedTab.value;
});
const previewColor = ref<ColourPreview | null>(null);
watch([view, uiEdit, activeTab], () => (previewColor.value = null));
// When both panels can't dock, ⌘J or ✦ AI opens the AI panel over the right side.
const aiOver = computed(
  () => windowWidth.value - INSPECTOR_MIN - DOCK_MIN_WIDTH < CENTER_MIN_WIDTH,
);
const inspectorWidth = computed(() => {
  if (inspectorOver.value) return Math.min(preferredWidth.value, windowWidth.value);
  const reserved = !aiOver.value && aiOpen.value && session.requests ? DOCK_MIN_WIDTH : 0;
  return Math.min(preferredWidth.value, windowWidth.value - CENTER_MIN_WIDTH - reserved);
});
const inspectorColumn = computed(() =>
  !panelShown.value || inspectorOver.value ? 32 : inspectorWidth.value,
);
const dockWidth = computed(() => {
  const width = Math.min(
    aiWidth.value,
    Math.max(DOCK_MIN_WIDTH, Math.round(windowWidth.value * 0.36)),
  );
  return aiOver.value
    ? width
    : Math.min(width, windowWidth.value - inspectorColumn.value - CENTER_MIN_WIDTH);
});
const aiOverOpen = ref(false);
function rememberCodeFocus(e: FocusEvent) {
  if (inCode.value && e.target instanceof HTMLElement) codeFocus = e.target;
}
function showPanel(tab: 'inspector' | 'assets' | null) {
  if (!inCode.value && tab) selectedTab.value = tab;
  if (inspectorOver.value) {
    inspectorOverOpen.value = !!tab;
    if (tab && aiOver.value) aiOverOpen.value = false;
  } else if (canToggleInspector.value) inspectorOpen.value = !!tab;
  if (inCode.value && !tab) codeFocus?.focus({ preventScroll: true });
}
function toggleInspector() {
  showPanel(activeTab.value === 'inspector' ? null : 'inspector');
  backToCanvas();
}
/** A click on a module shows its settings in place of Assets. A folded panel stays folded. */
function onModuleClick() {
  if (activeTab.value === 'assets') showPanel('inspector');
}
watch(aiOver, over => {
  if (over) aiOverOpen.value = false;
});
const aiShown = computed({
  get: () =>
    !!session.requests && !focusMode.value && (aiOver.value ? aiOverOpen.value : aiOpen.value),
  set: (open: boolean) => {
    if (aiOver.value) {
      aiOverOpen.value = open;
      if (open) inspectorOverOpen.value = false;
    } else aiOpen.value = open;
  },
});
session.panelsOpen = () => ({ inspector: panelShown.value, ai: aiShown.value });
function resizePanel(e: PointerEvent, side: 'left' | 'right') {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget as HTMLElement;
  el.setPointerCapture(e.pointerId);
  const move = (m: PointerEvent) => {
    if (side === 'left') preferredWidth.value = limitInspector(Math.round(m.clientX));
    else aiWidth.value = Math.round(Math.min(720, Math.max(320, window.innerWidth - m.clientX)));
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    if (side === 'left') store('den-kit:inspector-width', String(preferredWidth.value));
    else store('den-kit:ai-width', String(aiWidth.value));
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('lostpointercapture', up, { once: true });
}
/** Leaving an editor field: keys go to the patch or the plugin again. */
function backToCanvas() {
  (
    document.querySelector('[data-testid=sound-view], [data-testid=ui-view]') as HTMLElement | null
  )?.focus();
}

/** A completed non-text choice returns the playing and editing keys to the view. */
function controlChanged(e: Event) {
  const field = e.target;
  if (
    !(field instanceof HTMLElement) ||
    !field.matches('select, input[type=checkbox], input[type=range]')
  )
    return;
  if (
    field.closest('[data-testid=inspector], [data-testid=plugin-inspector]') ||
    (uiEdit.value && field.matches('[data-testid=ui-view] > .bar select'))
  ) {
    field.blur();
    backToCanvas();
  }
}

// ---- full screen: only the plugin -------------------------------------------------------
// What the person is looking at goes with every AI request.
watchEffect(() => {
  props.session.seeing.value = { view: view.value, edit: uiEdit.value, full: focusMode.value };
});
let aiWasOpen = true;
let viewBeforeFocus = view.value;
let uiWasEditing = false;
async function setFocus(on: boolean) {
  if (on === focusMode.value) return;
  if (on) {
    const previous = view.value;
    if (!switchView('ui')) return;
    aiWasOpen = aiOpen.value;
    viewBeforeFocus = previous;
    uiWasEditing = uiEdit.value;
    aiOpen.value = false;
    uiEdit.value = false;
    focusMode.value = true;
    try {
      await document.documentElement.requestFullscreen?.();
    } catch {
      /* the window still shows only the plugin */
    }
  } else {
    focusMode.value = false;
    aiOpen.value = aiWasOpen;
    view.value = viewBeforeFocus;
    setEdit(uiWasEditing);
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  }
}
function fullscreenChange() {
  if (!document.fullscreenElement && focusMode.value) void setFocus(false);
}

// One small status in the corner: quiet when all is well, words only when it matters.
// The estimated load, only once it is worth a glance (copies and parts can make a patch heavy).
const load = computed(() => {
  const cpu = session.validation.value.cost.cpu;
  return cpu < 0.25 ? null : { text: formatCpu(cpu), heavy: cpu > COST_LIMITS.warnCpu };
});
// Problems that belong to the whole patch, a lost input, the safety mute and the stop of ⌘..
const banner = computed(() => {
  const lines: string[] = [];
  if (session.healthMessage.value) lines.push(session.healthMessage.value);
  if (session.input.value === 'disconnected')
    lines.push('Audio input disconnected. Reconnect your device or choose another input.');
  if (session.soundStopped.value)
    lines.push(
      `Sound is stopped (${keyName('mod+.')}). Play a note, or change the patch or the Input, and it plays again.`,
    );
  for (const i of session.issues.value)
    if (!i.node && i.severity === 'error') lines.push(i.message);
  const compile = session.compile.value;
  if (compile.is === 'error' && !session.compileIssues.value.some(i => i.node))
    lines.push(compile.message);
  return [...new Set(lines)].slice(0, 3);
});

// ⌘Z / ⇧⌘Z are the only undo controls, so they must work after touching a
// slider, checkbox or menu; only text fields keep their own native undo (the AI prompt only while it has text).
// Letter keys go by their physical key (e.code), so ⌥ and keyboard layouts do not matter.
const TEXT_FIELD =
  'textarea, [contenteditable], input:not([type]), input[type=text], input[type=number], input[type=search]';
function keys(e: KeyboardEvent) {
  if (starting.value) return; // the start screen has the keys
  const mod = e.metaKey || e.ctrlKey;
  // In the AI prompt the view keys still work (no reaching for the mouse); in other text fields (code, names) they do not.
  const field = (e.target as HTMLElement).closest(TEXT_FIELD);
  // An inspector field that shows what the patch has (nothing typed since Enter) leaves the ⌘ keys (⌘Z, ⌥⌘E…) to the app, as in a design tool.
  const settled =
    field instanceof HTMLInputElement &&
    field.dataset.committed !== undefined &&
    field.value === field.dataset.committed;
  // Esc in an inspector field hands the keys back to the view (no reaching for the mouse).
  if (
    field instanceof HTMLInputElement &&
    e.key === 'Escape' &&
    !composing(e) &&
    field.closest('[data-testid=plugin-inspector], [data-testid=inspector]')
  ) {
    e.preventDefault();
    field.blur();
    backToCanvas();
    return;
  }
  if (field && !field.matches('[data-testid=ai-input]') && !(settled && mod)) return;
  if (
    mod &&
    !e.altKey &&
    !e.shiftKey &&
    e.code === 'KeyB' &&
    canToggleInspector.value &&
    !composing(e) &&
    !codeEditorOpen()
  ) {
    e.preventDefault();
    if (!e.repeat) toggleInspector();
    return;
  }
  if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyJ') {
    e.preventDefault();
    if (noAI) entrance.value?.togglePopover();
    else aiShown.value = !aiShown.value;
    return;
  }
  if (mod && !e.altKey && e.shiftKey && e.code === 'KeyK' && !focusMode.value && !composing(e)) {
    e.preventDefault();
    if (!e.repeat) keyboardOpen.value = !keyboardOpen.value;
    return;
  }
  if (mod && e.code === 'KeyE' && (e.altKey || !e.shiftKey)) {
    e.preventDefault();
    if (focusMode.value) return;
    if (e.altKey) switchView(view.value === 'ui' ? 'sound' : 'ui');
    else if (view.value !== 'ui') {
      if (switchView('ui')) setEdit(true);
    } else setEdit(!uiEdit.value);
    return;
  }
  if (mod && e.shiftKey && !e.altKey && e.code === 'KeyF') {
    e.preventDefault();
    void setFocus(!focusMode.value);
    return;
  }
  if (mod && e.altKey && e.code === 'KeyN') {
    e.preventDefault();
    openNew();
    return;
  }
  // The prompt keeps its own undo while something is typed; empty (as right after sending), it has nothing
  // to take back, so ⌘Z takes back the work (but not while drawing: there ⌘Z is for the marks).
  const emptyPrompt =
    field instanceof HTMLTextAreaElement &&
    field.matches('[data-testid=ai-input]') &&
    !field.value &&
    !session.inking.value &&
    mod &&
    (e.code === 'KeyZ' || e.code === 'KeyY');
  if (field && !settled && !emptyPrompt) return;
  if (mod && e.code === 'KeyZ') {
    e.preventDefault();
    if (e.shiftKey) session.redo();
    else session.undo();
  } else if (mod && e.code === 'KeyY') {
    e.preventDefault();
    session.redo();
  } else if (e.key === 'Escape' && !e.defaultPrevented) {
    editing.value = null;
    editingCanvas.value = null;
    menu.value = false;
    if (focusMode.value) void setFocus(false);
  }
}
function closeMenu(e: PointerEvent) {
  if (!(e.target as HTMLElement).closest('.patch-menu')) menu.value = false;
}
/** My parts saved in another window show up here too: a browser says when; the app's windows look again on focus. */
function storageChanged(e: StorageEvent) {
  if (e.key === MY_PARTS_KEY) void session.reloadMyParts();
}
function focused() {
  void session.reloadMyParts();
}
/**
 * A pod whose first start takes minutes starts by itself the first time den-kit opens (after the start overlay):
 * that first start installs the project's packages, so it is out of the way before the AI or a code part needs
 * the pod. The pod check is a button in the Code view (run while working, its
 * commands would queue ahead of the AI's).
 */
const POD_STARTED = 'den-kit:pod-started';
function firstPodStart() {
  const pod = session.pod;
  if (!pod || !pod.startsEarly || pod.booted) return;
  try {
    if (localStorage.getItem(POD_STARTED)) return;
    localStorage.setItem(POD_STARTED, String(Date.now()));
  } catch {
    return;
  }
  session.toast('info', 'Preparing code tools. The first setup may take a few minutes.');
  void pod.ensure().catch(() => undefined);
}
watch(
  () => session.engineState.value,
  s => {
    if (s === 'running') firstPodStart();
  },
);
onMounted(() => {
  window.addEventListener('den-kit:open-settings', openSettings);
  window.addEventListener('den-kit:open-share', openShare);
  window.addEventListener('den-kit:open-feedback', openFeedback);
  if (lifecycle) {
    stopHost.push(lifecycle.onUpdate(refreshUpdate), lifecycle.onShowSettings(openSettings));
    void refreshUpdate();
  }
  const fromSystem = session.feature('openFromSystem');
  if (fromSystem.is === 'available' && !session.refused.value)
    stopHost.push(fromSystem.openedFiles.onOpen(opened.listener));
  window.addEventListener('storage', storageChanged);
  window.addEventListener('focus', focused);
  window.addEventListener('keydown', keys);
  window.addEventListener('pointerdown', closeMenu, true);
  // The audio closes before the page goes away (unless it waits in the back/forward cache). Chrome can deadlock tearing
  // down a page whose AudioWorklet still plays: the page's main thread waits for the audio output thread, which never
  // returns, so a reload or a navigation never finishes. Closing the context stops the output while the worklet runs.
  window.addEventListener('pagehide', e => {
    session.saveNow();
    if (!e.persisted) void session.engine.dispose();
  });
  document.addEventListener('fullscreenchange', fullscreenChange);
  window.addEventListener('resize', onResize);
});
onBeforeUnmount(() => {
  window.removeEventListener('den-kit:open-settings', openSettings);
  window.removeEventListener('den-kit:open-share', openShare);
  window.removeEventListener('den-kit:open-feedback', openFeedback);
  for (const stop of stopHost.splice(0)) stop();
  window.removeEventListener('storage', storageChanged);
  window.removeEventListener('focus', focused);
  window.removeEventListener('keydown', keys);
  window.removeEventListener('pointerdown', closeMenu, true);
  document.removeEventListener('fullscreenchange', fullscreenChange);
  window.removeEventListener('resize', onResize);
});
function rename() {
  session.commit([{ op: 'setName', name: name.value }]);
}
// A name typed but not entered yet (Enter or leaving the field enters it) goes into the work when the page goes away.
function keepTypedName() {
  if (name.value === session.doc.value.name) return;
  rename();
  session.saveNow();
}
onMounted(() => window.addEventListener('pagehide', keepTypedName));
onBeforeUnmount(() => window.removeEventListener('pagehide', keepTypedName));
function openNew() {
  if (session.importing.value) return;
  menu.value = false;
  if (!session.canLeave()) return;
  newAsked.value = true;
  starting.value = true;
}
function started(asked: boolean) {
  starting.value = false;
  if (!focusMode.value) view.value = 'sound';
  if (asked) aiShown.value = true;
}
async function exportPatch() {
  menu.value = false;
  const filename = workFileName(session.doc.value.name);
  let bytes: Uint8Array;
  try {
    bytes = await session.exportWork();
  } catch (error) {
    session.toast('error', error instanceof Error ? error.message : String(error));
    return;
  }
  download(filename, bytes);
}
const copying = ref(false);
async function exportCopy({ raw, taken }: AutosaveCopy) {
  if (copying.value) return;
  copying.value = true;
  menu.value = false;
  try {
    const bytes = await session.exportAutosaveCopy(raw);
    const name = `Autosave-${taken}`;
    if (bytes) download(workFileName(name), bytes);
    else download(name + '.txt', raw);
  } catch (error) {
    session.toast(
      'error',
      error instanceof Error && error.name === 'TimeoutError'
        ? 'Preparing the autosave copy timed out. Try downloading it again.'
        : `Could not export the autosave: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    copying.value = false;
  }
}
function download(filename: string, data: string | Uint8Array) {
  const type = typeof data === 'string' ? 'text/plain' : 'application/zip';
  saveFile(filename, new Blob([data as BlobPart], { type }));
}
async function importPatch(e: Event) {
  menu.value = false;
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  // Emptied first, so the same file can be chosen again whatever happens to this one.
  input.value = '';
  if (!file) return;
  // The person opened another file from their system while they were choosing this one.
  if (opened.state.value.is !== 'none') opened.listener.refused(file.name);
  else await importFile(file);
}
/** Opens a work file in place of this work, and says why when it could not. */
async function importFile(file: File | OpenedFile): Promise<boolean> {
  try {
    if (!(await session.importWork(file))) return false;
    name.value = session.doc.value.name;
    return true;
  } catch (error) {
    session.toast(
      'error',
      `Import failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}
/** A start screen covers the views, and with them the notices, unless those are raised over it. */
const covered = computed(() => starting.value || session.engineState.value !== 'running');
</script>

<template>
  <div v-if="session.refused.value" class="refused" data-testid="work-refused" role="alert">
    <p>{{ session.refused.value }} Continue there, or close that window and reload this one.</p>
  </div>
  <div
    v-else
    class="kit-shell"
    :class="{ focus: focusMode }"
    :style="{ '--ai-w': aiShown && session.requests ? `${dockWidth}px` : '0px' }"
    @change="controlChanged"
  >
    <div v-show="!focusMode" class="toolbar">
      <div class="group">
        <span class="logo"><i v-for="k in 8" :key="k" /></span><b>den-kit</b
        ><input
          v-model="name"
          class="name"
          type="text"
          aria-label="Patch name"
          data-testid="patch-name"
          @change="rename"
        />
      </div>
      <div class="patch-menu">
        <button data-testid="patch-menu" :class="{ open: menu }" @click="menu = !menu">
          Patch ▾
        </button>
        <div v-if="menu" class="menu" data-testid="patch-menu-list">
          <button data-testid="menu-new" :disabled="session.importing.value" @click="openNew">
            New… <span class="kbd-hint">{{ keyName('mod+alt+N') }}</span>
          </button>
          <hr />
          <button
            data-testid="menu-import"
            :disabled="session.importing.value"
            @click="fileInput?.click()"
          >
            {{ session.importing.value ? 'Importing…' : 'Import…' }}
            <span class="menu-note">Replaces the current patch</span>
          </button>
          <button @click="exportPatch">Export</button>
          <button
            v-if="account"
            data-testid="menu-share"
            :disabled="session.importing.value"
            @click="openShare"
          >
            Share…
          </button>
          <template v-if="session.autosaveCopies.value.length">
            <hr />
            <span class="menu-head">Export autosave copy</span>
            <button
              v-for="copy in session.autosaveCopies.value"
              :key="copy.taken"
              :disabled="copying"
              data-testid="export-autosave"
              @click="exportCopy(copy)"
            >
              {{ new Date(copy.taken).toLocaleString() }}
            </button>
          </template>
        </div>
        <input
          ref="fileInput"
          type="file"
          accept=".denkit,application/zip"
          hidden
          data-testid="import-file"
          @change="importPatch"
        />
      </div>
      <div class="tabs">
        <button
          :class="{ active: view === 'sound' }"
          data-testid="view-sound"
          :title="`${VIEW_LABELS.sound} (${keyName('mod+alt+E')} switches)`"
          @click="switchView('sound')"
        >
          <i class="sound-mark" aria-hidden="true"></i>{{ VIEW_LABELS.sound }}
        </button>
        <button
          :class="{ active: view === 'ui' }"
          data-testid="view-ui"
          :title="`${VIEW_LABELS.ui} (${keyName('mod+alt+E')} switches)`"
          @click="switchView('ui')"
        >
          <i class="ui-mark" aria-hidden="true"></i>{{ VIEW_LABELS.ui }}
        </button>
        <button
          v-if="session.pod"
          :class="{ active: view === 'code' }"
          data-testid="view-code"
          :title="codeStatus ?? 'Edit files for custom UI parts and run commands'"
          @click="switchView('code')"
        >
          <i class="code-mark" aria-hidden="true"></i>{{ VIEW_LABELS.code }}
          <i
            v-if="codeStatus"
            class="pod-dot"
            :class="
              session.pod.status.value.is === 'unavailable' ? 'failed' : session.pod.status.value.is
            "
            aria-hidden="true"
          />
        </button>
      </div>
      <span class="spacer" />
      <slot name="toolbar" />
      <button
        v-if="lifecycle && updateReady"
        class="update-ready"
        data-testid="desktop-update-ready"
        :title="`den-kit ${updateReady} is ready to install`"
        @click="openSettings('updates')"
      >
        Update ready
      </button>
      <RecordMenu :ui-shown="view === 'ui'" @show-ui="switchView('ui')" />
      <button
        data-testid="desktop-settings-open"
        :title="lifecycle ? `Settings (${keyName('mod+,')})` : 'Settings'"
        @click="openSettings()"
      >
        Settings
      </button>
      <span
        v-if="load"
        class="status load"
        :class="{ heavy: load.heavy }"
        data-testid="patch-load"
        title="Estimated CPU load. Actual performance depends on your computer. The inspector shows each module's estimate."
        >{{ load.text }}</span
      >
      <button v-if="noAI" class="ai-toggle" data-testid="ai-open" popovertarget="ai-entrance">
        ✦ AI
      </button>
      <div v-if="noAI" ref="entrance" id="ai-entrance" popover>
        <p>{{ noAI.reason }}</p>
        <a
          v-if="noAI.link"
          :href="noAI.link.url"
          target="_blank"
          rel="noopener noreferrer"
          @click="session.usage?.event('link.open', { link: 'get-ai' })"
          >{{ noAI.link.label }}</a
        >
      </div>
      <button
        v-if="!aiShown && session.requests"
        class="ai-toggle"
        data-testid="ai-open"
        :title="`${aiBusy ? 'AI is working. ' : ''}Show the AI panel (${keyName('mod+J')})`"
        @click="aiShown = true"
      >
        <span v-if="aiBusy" class="ai-spinner" aria-hidden="true" />
        ✦ AI <span class="kbd-hint">{{ keyName('mod+J') }}</span>
      </button>
      <button
        v-if="feedback"
        class="feedback-toggle"
        data-testid="feedback-open"
        title="Send feedback"
        aria-label="Send feedback"
        :aria-expanded="!!feedback.shown.value"
        @click="toggleFeedback"
      >
        <span class="feedback-mark" aria-hidden="true" />
      </button>
    </div>
    <div class="body">
      <div class="left">
        <div class="main" :style="{ '--inspector-w': inspectorColumn + 'px' }">
          <div
            v-show="!focusMode"
            class="inspector-dock"
            :class="{ over: inspectorOver && panelShown, dragging: assetDragging }"
            :style="{ width: (panelShown ? inspectorWidth : inspectorColumn) + 'px' }"
            data-testid="inspector-dock"
          >
            <Sidebar :active="activeTab" :assets-only="inCode" @select="showPanel">
              <PluginInspector
                v-if="view === 'ui' && uiEdit"
                @preview-color="previewColor = $event"
                @edit-canvas="id => (editingCanvas = id)"
                @action="name => uiView?.action(name)"
                @open-code="openCode"
              />
              <Inspector v-else @edit-code="id => (editing = id)" />
            </Sidebar>
            <div
              v-if="panelShown && canToggleInspector"
              class="resizer"
              title="Drag to resize"
              @pointerdown="resizePanel($event, 'left')"
            />
          </div>
          <div
            class="workspace"
            :class="{ keeping: recordingUI && view !== 'ui' }"
            data-testid="workspace"
            @focusin="rememberCodeFocus"
          >
            <SoundView
              v-if="view === 'sound'"
              @edit-code="id => (editing = id)"
              @module-click="onModuleClick"
            />
            <CodeView v-else-if="view === 'code'" ref="codeView" :open="codeFile" />
            <UIView
              v-if="view === 'ui' || recordingUI"
              ref="uiView"
              :class="{ 'kept-under': view !== 'ui' }"
              :inert="view !== 'ui'"
              :edit="uiEdit"
              :play-only="recordingUI"
              :focus="focusMode"
              @update:edit="setEdit"
              :preview-color="previewColor"
              @fullscreen="setFocus(!focusMode)"
              @edit-canvas="id => (editingCanvas = id)"
            />
            <div
              v-if="banner.length"
              class="banner"
              :class="{
                below:
                  view === 'sound' || (view === 'ui' && session.input.value === 'disconnected'),
              }"
              data-testid="banner"
            >
              <div v-for="(line, i) in banner" :key="i">{{ line }}</div>
            </div>
            <button
              v-if="focusMode"
              class="primary leave-focus"
              data-testid="leave-focus"
              @click="setFocus(false)"
            >
              Leave full screen <span class="kbd-hint">Esc</span>
            </button>
            <slot name="workspace" />
          </div>
        </div>
        <div v-show="!focusMode" class="bottom"><KeyboardBar v-model:open="keyboardOpen" /></div>
      </div>
      <div
        v-if="session.requests"
        v-show="aiShown"
        class="ai-dock"
        :class="{ over: aiOver, dragging: assetDragging }"
        data-testid="ai-dock"
        :style="{ width: `${dockWidth}px` }"
      >
        <div class="resizer" title="Drag to resize" @pointerdown="resizePanel($event, 'right')" />
        <AiPanel
          ref="ai"
          class="docked"
          :shown="aiShown"
          :requests="session.requests"
          :llm="session.llm"
          :view="view"
          @request="aiShown = true"
          @leave="backToCanvas"
          @close="aiShown = false"
          @show-ui="switchView('ui')"
        />
      </div>
    </div>
    <CodeboxEditor
      v-if="editing && session.doc.value.nodes[editing]"
      :id="editing"
      @close="editing = null"
    />
    <ShareDialog
      v-if="shareOpen && hostAccount && account"
      :account="hostAccount"
      :login="account"
      @close="shareOpen = false"
    />
    <FeedbackCard
      v-if="feedback?.shown.value && account"
      :feedback="feedback"
      :login="account"
      :contact="contact"
    />
    <Settings
      v-if="settingsOpen"
      :account="account"
      :settings="aiSettings"
      :access="access"
      :build="session.host?.build"
      :lifecycle="lifecycle"
      :data="data"
      :section="settingsSection"
      @close="settingsOpen = false"
    />
    <CanvasEditor
      v-if="editingCanvas && session.doc.value.ui.elements[editingCanvas]"
      :id="editingCanvas"
      @close="editingCanvas = null"
    />
    <DataConsent v-if="asking && data" :data="data" @unkept="answerUnkept" />
    <OpenDialog
      v-if="replacing"
      ref="openDialog"
      :name="replacing.name"
      @answer="replacing.answer"
    />
    <Teleport :to="openDialog?.dialog" :disabled="!openDialog?.dialog">
      <div class="toasts" :class="{ raised: covered }">
        <DataNotice
          v-if="begun.length && data"
          :data="data"
          :kinds="begun"
          @settings="settingsForData"
        />
        <div v-if="session.importProgress.value" role="status" class="toast">
          <ActivityIndicator />{{ session.importProgress.value }}
        </div>
        <div
          v-for="[id, progress] in session.addingFiles.value"
          :key="id"
          role="status"
          class="toast"
        >
          <ActivityIndicator />{{ progress }}
        </div>
        <div v-if="copying && !starting" role="status" class="toast">
          <ActivityIndicator />Preparing autosave copy…
        </div>
        <div
          v-for="t in toasts"
          :role="t.kind === 'error' ? 'alert' : 'status'"
          :key="t.id"
          class="toast"
          :class="t.kind"
          data-testid="toast"
        >
          {{ t.text }}
        </div>
      </div>
    </Teleport>
    <StartOverlay v-if="!starting" />
    <StartScreen
      v-if="starting"
      :replaces="newAsked"
      :copying="copying"
      @export-copy="exportCopy"
      @close="started"
      @dismiss="starting = false"
      @settings="openSettings"
    />
  </div>
</template>
