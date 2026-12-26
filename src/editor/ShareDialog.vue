<script setup lang="ts">
// Ask about this work only while the dialog is open. Each publication takes a
// fresh snapshot, and only the finished upload can supply a link.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Account } from '../host/index.ts';
import type { accountSettings } from './account-settings.ts';
import { useSession } from './context.ts';
import { holdKeys } from './keys.ts';
import {
  buildPlayable,
  BuildError,
  playableSnapshot,
  type PreparationProgress,
} from './playable.ts';
import { getShare, publishShare, ShareError, stopShare } from './shares.ts';

const props = defineProps<{ account: Account; login: ReturnType<typeof accountSettings> }>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const work = session.doc.value.id;
const dialog = ref<HTMLDialogElement>();
const field = ref<HTMLInputElement>();
const controller = new AbortController();
const { signal } = controller;
type Link = { is: 'unknown' | 'signed-out' } | { is: 'ready'; id: string | null };
type Status =
  | { is: 'idle' }
  | { is: 'error' | 'success'; text: string }
  | { is: 'busy'; text: string; cancel?: boolean }
  | ({ is: 'preparing' } & PreparationProgress);

const state = shallowRef<Link>({ is: 'unknown' });
const status = shallowRef<Status>({ is: 'idle' });
const id = computed(() => (state.value.is === 'ready' ? state.value.id : null));
const link = computed(() => (id.value ? props.account.shareUrl(id.value) : ''));
const busy = computed(() => status.value.is === 'busy' || status.value.is === 'preparing');
const activity = computed(() => {
  const current = status.value;
  if (current.is !== 'preparing') return current.is === 'busy' ? current.text : '';
  let text = current.text + '…';
  if (current.stage === 'parts') {
    const pod = session.pod?.status.value;
    if (
      pod &&
      (pod.is === 'booting' ||
        pod.is === 'syncing' ||
        pod.is === 'installing' ||
        pod.is === 'starting')
    )
      text = pod.message;
  }
  return `Step ${current.step} of ${current.total} · ${text}`;
});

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
  const took = session.usage?.timed();
  const update = id.value !== null;
  /** The playable build could not be made, so nothing was sent. */
  let unbuilt = false;
  try {
    if (action === 'check') {
      status.value = { is: 'busy', text: 'Checking for a link…' };
      state.value = { is: 'ready', id: await getShare(props.account, work, signal) };
      status.value = { is: 'idle' };
    } else if (action === 'stop') {
      if (
        !id.value ||
        !confirm('Stop sharing? This link will stop working. Sharing again will create a new link.')
      )
        return;
      status.value = { is: 'busy', text: 'Stopping sharing…' };
      await stopShare(props.account, id.value, signal);
      session.usage?.event('share.stop', { ok: true }, took?.());
      state.value = { is: 'ready', id: null };
      status.value = { is: 'success', text: 'Sharing stopped. The old link no longer works.' };
    } else {
      const snapshot = playableSnapshot(session);
      const { doc } = snapshot;
      const assets = session.assetUrls.value;
      status.value = { is: 'busy', text: 'Requesting a link…', cancel: true };
      const result = await publishShare(props.account, {
        doc,
        id: id.value,
        signal,
        async build() {
          unbuilt = true;
          const made = await buildPlayable(session, snapshot, {
            signal,
            progress(value) {
              status.value = { is: 'preparing', ...value };
            },
          });
          // Controls can keep moving. Only use the screen if it drew the same work and files.
          if (session.doc.value.id !== doc.id || session.assetUrls.value !== assets)
            throw new BuildError('The files changed while preparing the link. Try again.');
          unbuilt = false;
          status.value = { is: 'busy', text: 'Starting the upload…', cancel: true };
          return made;
        },
        progress(sent, total) {
          status.value =
            sent === total
              ? { is: 'busy', text: 'Finishing…' }
              : { is: 'busy', text: `Uploading files… ${sent} of ${total}`, cancel: true };
        },
      });
      const seq = session.usage?.event(
        'share.publish',
        { ok: true, update, bytes: result.bytes, files: result.files },
        took?.(),
      );
      // What a work that is shared holds is recorded with it.
      session.usage?.workState(doc, { parent: seq });
      status.value = { is: 'success', text: id.value ? 'Share updated.' : 'Your link is ready.' };
      state.value = { is: 'ready', id: result.id };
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
      state.value = { is: cause.status === 401 ? 'signed-out' : 'unknown' };
      if (cause.status === 401 && action === 'check') {
        status.value = { is: 'idle' };
        return;
      }
    }
    status.value = {
      is: 'error',
      text:
        cause instanceof ShareError || cause instanceof BuildError
          ? cause.message
          : 'Could not share this work. Try again.',
    };
  } finally {
    if (action === 'check' && !shown && !signal.aborted) {
      shown = true;
      session.usage?.event('share.show', {
        signed_in:
          state.value.is === 'ready' ? true : state.value.is === 'signed-out' ? false : undefined,
      });
    }
  }
}

async function useLink(action: 'copy' | 'open') {
  if (!id.value) return;
  session.usage?.event('share.link', { action });
  status.value = { is: 'idle' };
  const current = status.value;
  try {
    if (action === 'open') await props.account.openShare(id.value);
    else {
      await navigator.clipboard.writeText(link.value);
      if (current === status.value) status.value = { is: 'success', text: 'Link copied.' };
    }
  } catch {
    if (current !== status.value) return;
    field.value?.select();
    status.value = {
      is: 'error',
      text:
        action === 'open'
          ? 'Could not open the link. Copy it into your browser.'
          : 'Could not copy the link. Select the link and copy it manually.',
    };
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
      <div v-else-if="login.pending || busy" class="row">
        <p class="activity" role="status">
          {{ login.pending ? 'Checking account…' : activity }}
        </p>
        <button
          v-if="status.is === 'preparing' || (status.is === 'busy' && status.cancel)"
          @click="emit('close')"
        >
          Cancel
        </button>
      </div>
      <template v-else-if="state.is === 'signed-out'">
        <p v-if="login.error" role="alert">{{ login.error }}</p>
        <div class="row">
          <button class="primary" @click="login.run('sign-in', 'share')">
            Sign in with Google
          </button>
          <span class="muted">Only sharing and feedback require an account.</span>
        </div>
      </template>
      <div v-else-if="state.is === 'unknown'" class="row">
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
      <p v-if="status.is === 'success'" role="status" class="success">{{ status.text }}</p>
      <p v-if="status.is === 'error'" role="alert">{{ status.text }}</p>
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
.activity {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 10px;
}
.activity::before {
  content: '';
  flex: none;
  width: 12px;
  height: 12px;
  border: 2px solid var(--accent-text);
  border-right-color: transparent;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .activity::before {
    animation: none;
  }
}
</style>
