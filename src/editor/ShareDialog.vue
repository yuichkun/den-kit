<script setup lang="ts">
// Ask about this work only while the dialog is open. Each publication takes a
// fresh snapshot, and only the finished upload can supply a link. Whether the link's
// page shows den-kit's badge changes at once, without a publication.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Account } from '../host/index.ts';
import type { accountSettings } from './account-settings.ts';
import { useSession } from './context.ts';
import { holdKeys } from './keys.ts';
import PlanCheckbox from './PlanCheckbox.vue';
import { buildPlayable, BuildError, type PreparationProgress } from './playable.ts';
import { getShare, publishShare, setBadge, ShareError, stopShare } from './shares.ts';

const props = defineProps<{ account: Account; login: ReturnType<typeof accountSettings> }>();
const emit = defineEmits<{ close: [] }>();
const session = useSession();
const work = session.doc.value.id;
const dialog = ref<HTMLDialogElement>();
const field = ref<HTMLInputElement>();
const controller = new AbortController();
const { signal } = controller;
type Link =
  | { is: 'unknown' | 'signed-out' }
  /** `badge` is whether the link's page shows the badge or, before there is a link, whether it will. */
  | { is: 'ready'; id: string | null; badge: boolean };
type Outcome = { is: 'error' | 'success'; text: string };
type Status =
  | { is: 'idle' }
  | Outcome
  /** The badge is changing. The last outcome stays on the screen meanwhile, so that nothing moves. */
  | { is: 'changing'; last: Outcome | null }
  | { is: 'busy'; text: string; cancel?: boolean }
  | ({ is: 'preparing' } & PreparationProgress);

const state = shallowRef<Link>({ is: 'unknown' });
const status = shallowRef<Status>({ is: 'idle' });
const id = computed(() => (state.value.is === 'ready' ? state.value.id : null));
const link = computed(() => (id.value ? props.account.shareUrl(id.value) : ''));
/** What says that the badge stays, where the person's account may not hide it. */
const badgeStays = computed(() => {
  const unbadged = session.feature('shareUnbadged');
  return unbadged.is === 'unavailable' ? unbadged.says.reason : null;
});
const badge = computed(
  () => badgeStays.value !== null || (state.value.is === 'ready' && state.value.badge),
);
const busy = computed(
  () =>
    status.value.is === 'changing' || status.value.is === 'busy' || status.value.is === 'preparing',
);
/** How the last action ended, while the dialog says so. */
const outcome = computed(() => {
  const current = status.value;
  if (current.is === 'changing') return current.last;
  return current.is === 'error' || current.is === 'success' ? current : null;
});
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

async function run(action: 'check' | 'publish' | 'badge' | 'stop') {
  if (busy.value || signal.aborted) return;
  const took = session.usage?.timed();
  const update = id.value !== null;
  /** The playable build could not be made, so nothing was sent. */
  let unbuilt = false;
  try {
    if (action === 'check') {
      status.value = { is: 'busy', text: 'Checking for a link…' };
      const share = await getShare(props.account, work, signal);
      state.value = { is: 'ready', ...(share ?? { id: null, badge: true }) };
      status.value = { is: 'idle' };
    } else if (action === 'badge') {
      if (!id.value) return;
      const change = { id: id.value, badge: !badge.value };
      status.value = { is: 'changing', last: outcome.value };
      await setBadge(props.account, change.id, change.badge, signal);
      state.value = { is: 'ready', ...change };
      status.value = {
        is: 'success',
        text: change.badge ? 'Badge shown on your link.' : 'Badge hidden on your link.',
      };
    } else if (action === 'stop') {
      if (
        !id.value ||
        !confirm('Stop sharing? This link will stop working. Sharing again will create a new link.')
      )
        return;
      status.value = { is: 'busy', text: 'Stopping sharing…' };
      await stopShare(props.account, id.value, signal);
      session.usage?.event('share.stop', { ok: true }, took?.());
      state.value = { is: 'ready', id: null, badge: badge.value };
      status.value = { is: 'success', text: 'Sharing stopped. The old link no longer works.' };
    } else {
      const doc = session.doc.value;
      const assets = session.assetUrls.value;
      status.value = { is: 'busy', text: 'Requesting a link…', cancel: true };
      const result = await publishShare(props.account, {
        doc,
        id: id.value,
        badge: badge.value,
        signal,
        async build() {
          unbuilt = true;
          const made = await buildPlayable(session, doc, {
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
      state.value = { is: 'ready', id: result.id, badge: result.badge };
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
        action === 'badge' && id.value
          ? 'Could not change the badge. Check your connection and try again.'
          : cause instanceof ShareError || cause instanceof BuildError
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

/** Takes the person's choice for the link they have, or keeps it for the one they make next. */
async function chooseBadge(box: HTMLInputElement) {
  if (id.value) {
    await run('badge');
    // A change that failed leaves the badge as it was.
    box.checked = badge.value;
  } else state.value = { is: 'ready', id: null, badge: box.checked };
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
      <div v-else-if="login.pending || activity" class="row">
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
      <template v-else>
        <div v-if="link" class="row">
          <input
            ref="field"
            aria-label="Share link"
            type="text"
            readonly
            :value="link"
            @focus="field?.select()"
          />
          <button class="primary" :disabled="busy" @click="useLink('copy')">Copy link</button>
          <button :disabled="busy" @click="useLink('open')">Open</button>
        </div>
        <p v-else class="muted">
          The link includes your patch, codebox code and assets. Later edits stay here until you
          update the share.
        </p>
        <!-- While it changes, it takes no press but keeps the keyboard's focus, which a disabled one loses. -->
        <PlanCheckbox
          data-testid="share-badge"
          :checked="badge"
          :stays="badgeStays"
          @click="busy && $event.preventDefault()"
          @change="chooseBadge($event.target as HTMLInputElement)"
        >
          Show a “Made with den-kit” badge in the corner
        </PlanCheckbox>
        <template v-if="link">
          <p class="muted">
            Your edits stay here until you update the share. The link stays the same.
          </p>
          <div class="row">
            <button :disabled="busy" @click="run('publish')">Update share</button>
            <button class="stop" :disabled="busy" @click="run('stop')">Stop sharing</button>
          </div>
        </template>
        <div v-else class="row">
          <button class="primary" @click="run('publish')">Share</button>
        </div>
      </template>
      <p v-if="outcome?.is === 'success'" role="status" class="success">{{ outcome.text }}</p>
      <p v-if="outcome?.is === 'error'" role="alert">{{ outcome.text }}</p>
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
/* The badge has usually changed by then, so the buttons do not blink. */
button:disabled {
  transition: opacity 0s 0.3s;
}
input[type='text'] {
  flex: 1 1 240px;
  min-width: 0;
  padding: 7px 8px;
}
.muted,
label {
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
