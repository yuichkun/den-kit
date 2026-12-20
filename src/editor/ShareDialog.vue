<script setup lang="ts">
// Ask about this work only while the dialog is open. Each publication takes a
// fresh snapshot, and only the finished upload can supply a link.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Account } from '../host/index.ts';
import { PARTS_FOLDER } from '../work/playable.ts';
import type { accountSettings } from './account-settings.ts';
import { useSession } from './context.ts';
import { holdKeys } from './keys.ts';
import { buildPlayable } from './playable.ts';
import { listPaths } from './session.ts';
import { sharePicture } from './share-picture.ts';
import { getShare, publishShare, ShareError, stopShare } from './shares.ts';

const props = defineProps<{ account: Account; login: ReturnType<typeof accountSettings> }>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const work = session.doc.value.id;
const dialog = ref<HTMLDialogElement>();
const field = ref<HTMLInputElement>();
const controller = new AbortController();
const { signal } = controller;
const state = ref<'unknown' | 'signed-out' | 'ready'>('unknown');
const id = ref<string | null>(null);
const link = computed(() => (id.value ? props.account.shareUrl(id.value) : ''));
const busy = ref('');
const message = ref('');
const error = ref('');
const warnings = ref<string[]>([]);
/** The usage record that the dialog opened is made once, when it is known whether the person is signed in. */
let shown = false;
/** Why sharing failed, as usage records name it. */
const failure = (cause: unknown) =>
  !(cause instanceof ShareError)
    ? 'other'
    : cause.status === 401
      ? 'signin'
      : cause.status === 413
        ? 'too-large'
        : cause.status === 404
          ? 'not-found'
          : cause.status === 400
            ? 'invalid'
            : cause.status === 0
              ? 'network'
              : 'other';

async function run(action: 'check' | 'publish' | 'stop') {
  if (busy.value || signal.aborted) return;
  error.value = message.value = '';
  const took = session.usage?.timed();
  const update = id.value !== null;
  /** The playable build could not be made, so nothing was sent. */
  let unbuilt = false;
  try {
    if (action === 'check') {
      busy.value = 'Checking for a link…';
      id.value = await getShare(props.account, work, signal);
      state.value = 'ready';
    } else if (action === 'stop') {
      if (
        !id.value ||
        !confirm('Stop sharing? This link will stop working. Sharing again will create a new link.')
      )
        return;
      busy.value = 'Stopping sharing…';
      await stopShare(props.account, id.value, signal);
      session.usage?.event('share.stop', { ok: true }, took?.());
      id.value = null;
      warnings.value = [];
      message.value = 'Sharing stopped. The old link no longer works.';
    } else {
      const doc = session.doc.value;
      const assets = session.assetUrls.value;
      busy.value = 'Preparing your work…';
      const result = await publishShare(props.account, {
        doc,
        id: id.value,
        signal,
        async build() {
          unbuilt = true;
          const made = await buildPlayable(session, doc);
          signal.throwIfAborted();
          const hasParts = Object.keys(made.build).some(path => path.startsWith(PARTS_FOLDER));
          const cover = await sharePicture(session, doc, hasParts);
          // Controls can keep moving. Only use the screen if it drew the same work and files.
          if (session.doc.value.id !== doc.id || session.assetUrls.value !== assets)
            throw new Error('The files changed while preparing the link. Try again.');
          unbuilt = false;
          return { ...made, cover };
        },
        progress(sent, total) {
          busy.value = sent === total ? 'Finishing…' : `Uploading files… ${sent} of ${total}`;
        },
      });
      const seq = session.usage?.event(
        'share.publish',
        { ok: true, update, bytes: result.bytes, files: result.files },
        took?.(),
      );
      // What a work that is shared holds is recorded with it.
      session.usage?.workState(doc, { parent: seq });
      message.value = id.value ? 'Share updated.' : 'Your link is ready.';
      id.value = result.id;
      warnings.value = result.notes;
      if (result.missing.length)
        warnings.value.push(
          `Could not include ${listPaths(result.missing)}. Check the files and update the share.`,
        );
    }
  } catch (cause) {
    if (signal.aborted) return;
    if (action === 'publish')
      session.usage?.event(
        'share.publish',
        { ok: false, update, reason: unbuilt ? 'build' : failure(cause) },
        took?.(),
      );
    else if (action === 'stop') session.usage?.event('share.stop', { ok: false }, took?.());
    if (cause instanceof ShareError && (cause.status === 401 || cause.status === 404)) {
      id.value = null;
      warnings.value = [];
      state.value = cause.status === 401 ? 'signed-out' : 'unknown';
      if (cause.status === 401 && action === 'check') return;
    }
    error.value = cause instanceof Error ? cause.message : 'Could not share this work. Try again.';
  } finally {
    busy.value = '';
    if (action === 'check' && !shown && !signal.aborted) {
      shown = true;
      session.usage?.event('share.show', {
        signed_in:
          state.value === 'ready' ? true : state.value === 'signed-out' ? false : undefined,
      });
    }
  }
}

async function useLink(action: 'copy' | 'open') {
  if (!id.value) return;
  session.usage?.event('share.link', { action });
  error.value = message.value = '';
  try {
    if (action === 'open') await props.account.openShare(id.value);
    else {
      await navigator.clipboard.writeText(link.value);
      message.value = 'Link copied.';
    }
  } catch {
    field.value?.select();
    error.value =
      action === 'open'
        ? 'Could not open the link. Copy it into your browser.'
        : 'Could not copy the link. Select the link and copy it manually.';
  }
}

let releaseKeys: (() => void) | undefined;
onMounted(() => {
  releaseKeys = holdKeys(() => {});
  dialog.value!.showModal();
});
watch(
  () => props.login.pending,
  pending => {
    if (!pending) void run('check');
  },
  { immediate: true },
);
watch(
  () => session.doc.value.id,
  () => emit('close'),
);
onBeforeUnmount(() => {
  controller.abort();
  releaseKeys?.();
  dialog.value?.close();
});
</script>

<template>
  <dialog
    ref="dialog"
    aria-modal="true"
    aria-labelledby="share-title"
    @cancel.prevent="emit('close')"
  >
    <header>
      <h2 id="share-title">
        Share <span class="as-written">{{ session.doc.value.name }}</span>
      </h2>
      <button aria-label="Close sharing" @click="emit('close')">×</button>
    </header>
    <div class="content">
      <p>Anyone with the link can play this work. It can also appear in search results.</p>
      <div v-if="login.pending === 'sign-in'" class="row">
        <span role="status">Continue in your browser.</span>
        <button @click="login.run('cancel')">Cancel</button>
      </div>
      <p v-else-if="login.pending" role="status">Checking account…</p>
      <p v-else-if="busy" role="status">{{ busy }}</p>
      <template v-else-if="state === 'signed-out'">
        <p v-if="login.error" role="alert">{{ login.error }}</p>
        <div class="row">
          <button class="primary" @click="login.run('sign-in', 'share')">
            Sign in with Google
          </button>
          <span class="muted">Only sharing requires an account.</span>
        </div>
      </template>
      <div v-else-if="state === 'unknown'" class="row">
        <button @click="run('check')">Try again</button>
      </div>
      <template v-else-if="link">
        <div class="row">
          <input
            ref="field"
            aria-label="Share link"
            type="text"
            readonly
            :value="link"
            @focus="field?.select()"
          />
          <button class="primary" @click="useLink('copy')">Copy link</button>
          <button @click="useLink('open')">Open</button>
        </div>
        <p class="muted">
          Your edits stay here until you update the share. The link stays the same.
        </p>
        <div class="row">
          <button @click="run('publish')">Update share</button>
          <button class="stop" @click="run('stop')">Stop sharing</button>
        </div>
      </template>
      <template v-else>
        <p class="muted">
          The link includes your patch, codebox code and assets. Later edits stay here until you
          update the share.
        </p>
        <div class="row">
          <button class="primary" @click="run('publish')">Share</button>
        </div>
      </template>
      <p v-if="message" role="status" class="success">{{ message }}</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-for="warning in warnings" :key="warning" role="status" class="warning">{{ warning }}</p>
    </div>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(540px, 94vw);
  max-height: 90vh;
  padding: 0;
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
dialog::backdrop {
  background: color-mix(in srgb, var(--app-canvas) 60%, transparent);
}
header,
.row {
  display: flex;
  gap: 10px;
  align-items: center;
}
header {
  justify-content: space-between;
  padding: 18px 24px;
  border-bottom: 1px solid var(--line-subtle);
}
h2,
p {
  margin: 0;
}
h2 {
  font: var(--weight-title) 20px var(--font-control);
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
}
.content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  padding: 20px 24px 24px;
  line-height: 1.5;
}
.row {
  flex-wrap: wrap;
  font-size: 13px;
}
button {
  padding: 7px 12px;
}
input[type='text'] {
  flex: 1 1 240px;
  min-width: 0;
  padding: 7px 8px;
}
.muted {
  font-size: 13px;
}
.stop,
[role='alert'] {
  color: var(--state-danger);
}
.success {
  color: var(--state-ok);
}
.warning {
  color: var(--state-warn);
}
</style>
