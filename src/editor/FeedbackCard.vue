<script setup lang="ts">
// The feedback form: a card over the top right of the editor that leaves the patch, the plugin
// and the AI panel in use. The person writes, sees everything that goes with the text (each file
// with a check mark, and the diagnostics as they are sent) and sends it. What it shows and does is
// in feedback.ts.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import type { accountSettings } from './account-settings.ts';
import { useSession } from './context.ts';
import FeedbackAsset from './FeedbackAsset.vue';
import { composing } from './keys.ts';
import type { Feedback } from './feedback.ts';
import { FEEDBACK_LIMITS } from './feedback-send.ts';
import { typeGroup } from './grid-style.ts';
import { sizeText } from './size-text.ts';

const props = defineProps<{
  feedback: Feedback;
  login: ReturnType<typeof accountSettings>;
  /** Where the person can write when the form cannot send; null where the deployment names nobody. */
  contact: string | null;
}>();
const session = useSession();
const feedback = props.feedback;
const state = feedback.state;
const sending = computed(() => state.value.is === 'sending');
const textarea = ref<HTMLTextAreaElement>();
const fileInput = ref<HTMLInputElement>();
const assetsOpen = ref(false);
const diagnosticsOpen = ref(false);

/** The account says the person is signed out: signing in stands in Send's place. */
const signedOut = computed(() => props.login.info?.signedIn === false);
// The service said so when sending: ask the account, which then offers the sign-in.
watch(
  () => state.value.is === 'failed' && state.value.signedOut,
  refused => {
    if (refused) void props.login.run('check');
  },
);
watch(
  () => props.login.info?.signedIn,
  signedIn => {
    if (signedIn) feedback.signedIn();
  },
);

// A picture's bytes as an address an <img> shows, for as long as the picture is shown.
function pictureUrl(bytes: () => Uint8Array | null | undefined, type: string) {
  const url = ref<string | null>(null);
  watch(
    bytes,
    (data, _, onCleanup) => {
      url.value = data ? URL.createObjectURL(new Blob([new Uint8Array(data)], { type })) : null;
      const made = url.value;
      onCleanup(() => made && URL.revokeObjectURL(made));
    },
    { immediate: true },
  );
  return url;
}
const screenshotUrl = pictureUrl(() => feedback.screenshot.value?.data, 'image/jpeg');
const workUrl = pictureUrl(() => feedback.workPicture.value, 'image/png');
const addedUrls = ref<Array<string | null>>([]);
watch(
  feedback.files,
  (files, _, onCleanup) => {
    addedUrls.value = files.map(file =>
      file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    );
    const made = addedUrls.value;
    onCleanup(() => made.forEach(url => url && URL.revokeObjectURL(url)));
  },
  { immediate: true },
);

/**
 * The patch as boxes in the colors of their types, for the work's row: the whole of a small
 * patch, and the top left corner of a large one, so that the boxes stay large enough to see.
 */
const BOX = { w: 150, h: 64 };
const CORNER = { w: 1000, h: 625 };
const patch = computed(() => {
  const nodes = Object.values(session.doc.value.nodes).filter(node => node.inside === undefined);
  const edge = (pick: (...values: number[]) => number, axis: 'x' | 'y') =>
    nodes.length ? pick(...nodes.map(node => node.pos[axis])) : 0;
  const x0 = edge(Math.min, 'x');
  const y0 = edge(Math.min, 'y');
  const width = Math.min(edge(Math.max, 'x') + BOX.w - x0, CORNER.w);
  const height = Math.min(edge(Math.max, 'y') + BOX.h - y0, CORNER.h);
  return {
    view: `${x0} ${y0} ${width} ${height}`,
    boxes: nodes
      .filter(n => n.pos.x < x0 + 2 * CORNER.w && n.pos.y < y0 + 2 * CORNER.h)
      .map(node => ({
        id: node.id,
        x: node.pos.x,
        y: node.pos.y,
        group: typeGroup(session.catalog.find(node.type)),
      })),
  };
});

const chosenCount = computed(() => feedback.chosen.value.size);
const diagnosticsText = computed(() => JSON.stringify(feedback.diagnostics.value, null, 2));
const workTooLarge = computed(
  () => feedback.attached('work') && feedback.workBytes.value > FEEDBACK_LIMITS.fileBytes,
);

function addFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  feedback.add([...(input.files ?? [])]);
  input.value = '';
}

onMounted(async () => {
  // Whether the person is signed in decides what stands in Send's place.
  if (!props.login.pending && !props.login.info) void props.login.run('check');
  if (feedback.shown.value?.byPerson) {
    await nextTick();
    textarea.value?.focus();
  }
});
/** Esc closes the form, except while it belongs to an input method. */
function escape(event: KeyboardEvent) {
  if (composing(event)) return;
  event.stopPropagation();
  feedback.close();
}
</script>

<template>
  <section
    class="feedback"
    role="dialog"
    aria-labelledby="feedback-title"
    data-testid="feedback"
    @keydown.esc="escape"
  >
    <header>
      <h2 id="feedback-title">Feedback</h2>
      <button aria-label="Close feedback" data-testid="feedback-close" @click="feedback.close()">
        ×
      </button>
    </header>
    <div class="content">
      <textarea
        ref="textarea"
        v-model="feedback.text.value"
        class="as-written"
        aria-label="Your feedback"
        data-testid="feedback-text"
        placeholder="What happened? Or what do you wish for?"
        :maxlength="FEEDBACK_LIMITS.textLength"
        :disabled="sending"
        @change="feedback.keep()"
      />
      <div class="attach-head">
        <span class="label">Attach</span>
        <button class="add" :disabled="sending" @click="fileInput?.click()">+ File…</button>
        <input
          ref="fileInput"
          type="file"
          multiple
          hidden
          data-testid="feedback-file"
          @change="addFiles"
        />
      </div>
      <ul class="entries">
        <li v-if="feedback.screenshot.value" class="entry">
          <label class="line">
            <input
              type="checkbox"
              data-testid="feedback-screenshot"
              :checked="feedback.attached('screenshot')"
              :disabled="sending"
              @change="feedback.toggle('screenshot', ($event.target as HTMLInputElement).checked)"
            />
            <span class="picture" aria-hidden="true"
              ><img v-if="screenshotUrl" :src="screenshotUrl" alt=""
            /></span>
            <span class="what">Screenshot</span>
            <span class="size">{{ sizeText(feedback.screenshot.value.data.byteLength) }}</span>
          </label>
        </li>
        <li class="entry">
          <div class="line">
            <input
              type="checkbox"
              aria-label="Attach the work"
              data-testid="feedback-work"
              :checked="feedback.attached('work')"
              :disabled="sending"
              @change="feedback.toggle('work', ($event.target as HTMLInputElement).checked)"
            />
            <span class="picture work" aria-hidden="true">
              <svg :viewBox="patch.view" preserveAspectRatio="xMinYMin meet">
                <rect
                  v-for="box in patch.boxes"
                  :key="box.id"
                  :class="`cat-${box.group}`"
                  :x="box.x"
                  :y="box.y"
                  :width="BOX.w"
                  :height="BOX.h"
                  rx="8"
                />
              </svg>
              <img v-if="workUrl" :src="workUrl" alt="" />
            </span>
            <span class="what">
              <span class="as-written name">{{ session.doc.value.name }}</span>
              <span class="parts">
                <span v-for="part in feedback.parts.value" :key="part" class="part">{{
                  part
                }}</span>
                <button
                  v-if="feedback.assets.value.length"
                  class="assets-toggle"
                  data-testid="feedback-assets"
                  :aria-expanded="assetsOpen"
                  :disabled="sending || !feedback.attached('work')"
                  @click="assetsOpen = !assetsOpen"
                >
                  Assets <b>{{ chosenCount }}</b> of {{ feedback.assets.value.length }}
                  <span aria-hidden="true">▾</span>
                </button>
              </span>
            </span>
            <span class="size" :class="{ over: workTooLarge }">{{
              sizeText(feedback.workBytes.value)
            }}</span>
          </div>
          <div v-if="assetsOpen && feedback.attached('work')" class="assets">
            <div class="choose">
              <button
                v-if="!feedback.codeReads.value"
                :aria-pressed="feedback.choosing.value.is === 'used'"
                :disabled="sending"
                @click="feedback.choice.value = { is: 'used' }"
              >
                Used <span class="count">{{ feedback.used.value.size }}</span>
              </button>
              <button
                :aria-pressed="feedback.choosing.value.is === 'all'"
                :disabled="sending"
                @click="feedback.choice.value = { is: 'all' }"
              >
                All <span class="count">{{ feedback.assets.value.length }}</span>
              </button>
              <button
                :aria-pressed="feedback.choosing.value.is === 'none'"
                :disabled="sending"
                @click="feedback.choice.value = { is: 'none' }"
              >
                None
              </button>
              <span class="sum"
                >{{ chosenCount }} of {{ feedback.assets.value.length }} ·
                {{ sizeText(feedback.chosenBytes.value) }}</span
              >
            </div>
            <p v-if="feedback.codeReads.value" class="muted">
              The work's code can read any of them.
            </p>
            <div class="list">
              <FeedbackAsset
                v-for="asset in feedback.assets.value"
                :key="asset.id"
                :asset="asset"
                :chosen="feedback.chosen.value.has(asset.id)"
                :used="feedback.used.value.has(asset.id)"
                :disabled="sending"
                @pick="on => feedback.pick(asset.id, on)"
              />
            </div>
          </div>
        </li>
        <li v-if="feedback.chat.value.length" class="entry">
          <label class="line">
            <input
              type="checkbox"
              data-testid="feedback-chat"
              :checked="feedback.attached('chat')"
              :disabled="sending"
              @change="feedback.toggle('chat', ($event.target as HTMLInputElement).checked)"
            />
            <span class="picture mark" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <path d="M4 5h16v11H9l-5 4z" stroke-linejoin="round" />
              </svg>
            </span>
            <span class="what"
              >AI chat
              <span class="muted"
                >{{ feedback.requests.value }}
                {{ feedback.requests.value === 1 ? 'request' : 'requests' }}</span
              ></span
            >
            <span class="size">{{ sizeText(feedback.chatBytes.value) }}</span>
          </label>
        </li>
        <li v-for="(file, index) in feedback.files.value" :key="index" class="entry">
          <label class="line">
            <input
              type="checkbox"
              checked
              :aria-label="`Attach ${file.name}`"
              :disabled="sending"
              @change="feedback.remove(index)"
            />
            <span class="picture" :class="{ mark: !addedUrls[index] }" aria-hidden="true">
              <img v-if="addedUrls[index]" :src="addedUrls[index]!" alt="" />
              <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <path d="M6 3h8l5 5v13H6zM14 3v6h5" />
              </svg>
            </span>
            <span class="what as-written">{{ file.name }}</span>
            <span class="size" :class="{ over: file.size > FEEDBACK_LIMITS.fileBytes }">{{
              sizeText(file.size)
            }}</span>
          </label>
        </li>
      </ul>
      <p v-if="feedback.problem.value" role="alert" data-testid="feedback-problem">
        {{ feedback.problem.value }}
      </p>
      <p v-if="state.is === 'failed' && !signedOut" role="alert" data-testid="feedback-error">
        {{ state.text }}
      </p>
      <p v-if="login.error" role="alert" data-testid="feedback-account-error">
        {{ login.error }}
        <template v-if="contact && signedOut"
          >If signing in keeps failing, write to
          <span class="contact as-written">{{ contact }}</span
          >.</template
        >
      </p>
      <pre
        v-if="diagnosticsOpen"
        id="feedback-diagnostics"
        class="diagnostics as-written"
        role="group"
        tabindex="0"
        aria-label="Diagnostics"
        >{{ diagnosticsText }}</pre>
      <footer>
        <button
          class="add"
          data-testid="feedback-diagnostics"
          aria-controls="feedback-diagnostics"
          :aria-expanded="diagnosticsOpen"
          @click="diagnosticsOpen = !diagnosticsOpen"
        >
          Diagnostics included
        </button>
        <div class="actions">
          <template v-if="state.is === 'sending'">
            <span class="activity" role="status"><ActivityIndicator />{{ state.text }}</span>
            <button @click="feedback.cancel()">Cancel</button>
          </template>
          <template v-else-if="login.pending === 'sign-in'">
            <span role="status">Continue in your browser.</span>
            <button @click="login.run('cancel')">Cancel</button>
          </template>
          <span v-else-if="login.pending" class="activity" role="status"
            ><ActivityIndicator />Checking account…</span
          >
          <template v-else-if="signedOut">
            <span class="muted">Sending needs an account.</span>
            <button
              class="primary"
              data-testid="feedback-sign-in"
              @click="login.run('sign-in', 'feedback')"
            >
              Sign in with Google
            </button>
          </template>
          <button
            v-else
            class="primary"
            data-testid="feedback-send"
            :disabled="!feedback.canSend.value"
            @click="feedback.send()"
          >
            Send
          </button>
        </div>
      </footer>
    </div>
  </section>
</template>

<style scoped>
.feedback {
  position: fixed;
  top: 52px;
  right: calc(var(--ai-w, 0px) + 14px);
  z-index: 45;
  display: flex;
  flex-direction: column;
  width: min(540px, calc(100vw - var(--ai-w, 0px) - 28px));
  max-height: calc(100vh - 66px);
  background: var(--app-chrome);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}
header,
footer,
.actions,
.attach-head,
.line,
.choose,
.parts {
  display: flex;
  align-items: center;
  gap: 8px;
}
header {
  justify-content: space-between;
  padding: 14px 18px 6px;
}
h2,
p,
ul {
  margin: 0;
}
h2 {
  font: var(--weight-title) 17px var(--font-control);
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
}
header button,
.add {
  background: transparent;
  border-color: transparent;
}
.content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
  padding: 8px 18px 16px;
  overflow-y: auto;
  font-size: 13px;
  line-height: 1.45;
}
textarea {
  min-height: 132px;
  padding: 10px 12px;
  resize: vertical;
  field-sizing: content;
  max-height: 40vh;
  font: 15px/1.5 var(--font-ui);
}
.attach-head {
  justify-content: space-between;
}
.label {
  color: var(--text-muted);
  text-transform: var(--case-control);
  letter-spacing: var(--tracking-control);
}
.add {
  padding: 2px 4px;
  color: var(--text-muted);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.entries {
  display: grid;
  gap: 8px;
  padding: 0;
  list-style: none;
}
.line {
  gap: 12px;
  min-height: 60px;
}
.picture {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 96px;
  height: 60px;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  background: var(--app-canvas);
  color: var(--text-muted);
  overflow: hidden;
}
.picture > img,
.picture > svg {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.picture.mark > svg {
  width: 24px;
  height: 24px;
}
.picture.work > svg {
  padding: 6px;
}
.picture.work rect {
  fill: var(--c);
}
/* The plugin screen lies over the patch's corner. */
.picture.work > img {
  position: absolute;
  right: 4px;
  bottom: 4px;
  width: 58%;
  height: auto;
  max-height: 80%;
  object-fit: contain;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-control);
  box-shadow: var(--shadow-card);
}
.what {
  display: grid;
  gap: 4px;
  flex: 1;
  min-width: 0;
  font-size: 14px;
}
.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.parts {
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
}
.part {
  padding: 1px 7px;
  border-radius: var(--radius-control);
  background: var(--app-field);
  color: var(--text-muted);
}
.assets-toggle {
  padding: 1px 7px;
  font-size: 12px;
}
.size {
  flex: none;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.size.over,
[role='alert'] {
  color: var(--state-danger);
}
.contact {
  user-select: all;
}
.assets {
  display: grid;
  gap: 8px;
  margin: 4px 0 0 28px;
  padding: 10px 12px;
  border-radius: var(--radius-control);
  background: var(--app-field);
}
.choose button {
  padding: 2px 9px;
}
.choose button[aria-pressed='true'] {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--text-on-ink);
}
.sum {
  margin-left: auto;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.list {
  display: grid;
  gap: 2px;
  max-height: 172px;
  overflow-y: auto;
}
.diagnostics {
  max-height: 180px;
  margin: 0;
  padding: 10px 12px;
  overflow: auto;
  border-radius: var(--radius-control);
  background: var(--app-field);
  font: 12px/1.5 var(--font-mono);
  white-space: pre-wrap;
}
footer {
  flex-wrap: wrap;
  gap: 10px;
}
/* What stands in Send's place keeps to the right, also on a line of its own. */
.actions {
  gap: 10px;
  margin-left: auto;
}
.actions button {
  flex: none;
}
.activity {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
footer .primary {
  padding: 7px 18px;
}
</style>
