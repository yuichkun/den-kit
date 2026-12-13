<script setup lang="ts">
// The left column keeps each tab mounted and scrolled independently. The rail
// opens either tab directly. Project has no inspector and Code keeps its column.
import { computed, nextTick, ref } from 'vue';
import { useKeys } from './context.ts';
import { composing } from './keys.ts';
import AssetPanel from './plugin/AssetPanel.vue';

type Tab = 'inspector' | 'assets';
const props = defineProps<{ active: Tab | null; project: boolean; fixed: boolean }>();
const emit = defineEmits<{ select: [tab: Tab | null] }>();
const keyName = useKeys();
const hint = computed(() => (props.fixed || props.project ? '' : ' (' + keyName('mod+B') + ')'));
const header = ref<HTMLElement | null>(null);

function open(tab: Tab) {
  emit('select', tab);
  void nextTick(() =>
    header.value
      ?.querySelector<HTMLElement>(props.project ? 'button' : '[aria-selected=true]')
      ?.focus(),
  );
}

function navigate(e: KeyboardEvent) {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || composing(e)) return;
  let next: Tab;
  if (e.key === 'Home') next = 'inspector';
  else if (e.key === 'End') next = 'assets';
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    next = props.active === 'inspector' ? 'assets' : 'inspector';
  else return;
  e.preventDefault();
  open(next);
}
</script>

<template>
  <div v-if="!active" class="rail" data-sidebar-tools>
    <div v-if="!project" class="tool">
      <button
        aria-label="Show inspector"
        data-testid="inspector-open"
        aria-describedby="rail-inspector-tip"
        @click="open('inspector')"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M2 6h3m4 0h9M2 14h9m4 0h3" />
          <circle cx="7" cy="6" r="2" />
          <circle cx="13" cy="14" r="2" />
        </svg>
      </button>
      <span id="rail-inspector-tip" role="tooltip">Inspector{{ hint }}</span>
    </div>
    <div class="tool">
      <button
        aria-label="Show assets"
        data-testid="assets-open"
        aria-describedby="rail-assets-tip"
        @click="open('assets')"
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M2 16V4h6l2 2h8v10zM2 8h16" />
        </svg>
      </button>
      <span id="rail-assets-tip" role="tooltip">Assets</span>
    </div>
  </div>
  <div v-show="active" class="sidebar">
    <div ref="header" class="heading" data-sidebar-tools>
      <h3 v-if="project" id="project-assets">Assets</h3>
      <div v-else role="tablist" aria-label="Sidebar" class="tabs" @keydown="navigate">
        <div class="tool">
          <button
            role="tab"
            id="inspector-tab"
            data-testid="inspector-tab"
            :class="{ active: active === 'inspector' }"
            :aria-selected="active === 'inspector'"
            :tabindex="active === 'inspector' ? 0 : -1"
            aria-controls="inspector-content"
            :aria-describedby="hint ? 'inspector-tip' : undefined"
            @click="emit('select', 'inspector')"
          >
            Inspector
          </button>
          <span v-if="hint" id="inspector-tip" role="tooltip">Inspector{{ hint }}</span>
        </div>
        <button
          role="tab"
          id="assets-tab"
          data-testid="assets-tab"
          :class="{ active: active === 'assets' }"
          :aria-selected="active === 'assets'"
          :tabindex="active === 'assets' ? 0 : -1"
          aria-controls="assets-content"
          @click="emit('select', 'assets')"
        >
          Assets
        </button>
      </div>
      <div v-if="!fixed" class="tool close">
        <button
          :aria-label="active === 'inspector' ? 'Hide inspector' : 'Hide assets'"
          :data-testid="active === 'inspector' ? 'inspector-close' : 'assets-close'"
          aria-describedby="close-tip"
          @click="emit('select', null)"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12 4 6 10l6 6" /></svg>
        </button>
        <span id="close-tip" role="tooltip">{{
          active === 'inspector' ? 'Hide inspector' + hint : 'Hide assets'
        }}</span>
      </div>
    </div>
    <div
      v-show="active === 'inspector'"
      class="inspector-scroll"
      id="inspector-content"
      role="tabpanel"
      :aria-labelledby="project ? undefined : 'inspector-tab'"
    >
      <slot />
    </div>
    <div
      v-show="active === 'assets'"
      class="assets-content"
      id="assets-content"
      data-sidebar-tools
      :role="project ? 'region' : 'tabpanel'"
      :aria-labelledby="project ? 'project-assets' : 'assets-tab'"
    >
      <AssetPanel :active="active === 'assets'" />
    </div>
  </div>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  overflow: visible;
}
.inspector-scroll,
.assets-content {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border-radius: 0 0 var(--dock-radius) var(--dock-radius);
}
.heading {
  display: flex;
  align-items: center;
  padding: 4px 6px;
  border-bottom: 1px solid var(--line-subtle);
}
.heading h3 {
  margin: 0 8px;
}
.rail {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding-top: 4px;
  background: var(--app-chrome);
}
.close {
  margin-left: auto;
}
.close button,
.rail button {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  background: transparent;
  border: 0;
  color: var(--text-muted);
}
svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.tabs button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.tool {
  position: relative;
}
[role='tooltip'] {
  display: none;
  position: absolute;
  z-index: 24;
  top: calc(100% + 4px);
  left: 0;
  pointer-events: none;
  white-space: nowrap;
  font-size: 12px;
  padding: 4px 8px;
  border-radius: var(--radius-control);
  color: var(--text-on-ink);
  background: var(--ink);
}
button:is(:hover, :focus-visible) + [role='tooltip'] {
  display: block;
}
.close [role='tooltip'] {
  left: auto;
  right: 0;
}
.rail [role='tooltip'] {
  top: 0;
  left: calc(100% + 4px);
}
</style>
