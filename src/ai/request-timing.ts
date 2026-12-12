// Local desktop diagnostics. The bridge matches calls before recording milestones and edit failure codes.
import { nextTick } from 'vue';
import { editFailure, type EditFailureObserver } from './edit-diagnostics.ts';

export let timingEnabled = false;
export function enableRequestTiming() {
  timingEnabled = true;
}

export type TimingPhase = 'validation' | 'compile' | 'plugin.check' | 'finish.check';
type Send = (row: Record<string, unknown>) => void;

export class RequestTiming {
  private first = new Set<string>();
  private added = new Set<string>();
  private stopWatching?: () => void;
  private frame = 0;
  private finished = false;

  private readonly id: string;
  private readonly start: number;
  private readonly send: Send;
  constructor(id: string, start: number, send: Send, view: string) {
    this.id = id;
    this.start = start;
    this.send = send;
    this.mark('submit', { originMs: performance.timeOrigin + start, view }, start);
  }

  mark(event: string, fields: Record<string, unknown> = {}, now = performance.now()) {
    this.send({
      kind: 'ai-timing',
      id: this.id,
      event,
      ms: Math.round(now - this.start),
      ...fields,
    });
  }

  phase(name: TimingPhase) {
    const start = performance.now();
    return () => this.mark(name, { durationMs: Math.round(performance.now() - start) });
  }

  editObserver(callId: string): EditFailureObserver {
    return (stage, code, at) =>
      this.mark('edit.rejected', { callId, ...editFailure(stage, code, at) });
  }

  edit(created: string[]) {
    this.mark('edit.applied');
    for (const id of created) this.added.add(id);
    if (created.length && !this.stopWatching && typeof document !== 'undefined') this.watchCanvas();
    this.observe();
  }

  private once(name: string) {
    if (this.first.has(name)) return;
    this.first.add(name);
    this.mark(name);
  }

  // Vue flushes the edit first. A frame is a browser paint opportunity; the recording shows actual pixels.
  observe() {
    if (this.frame || this.finished || typeof requestAnimationFrame !== 'function') return;
    this.frame = -1;
    void nextTick(() => {
      if (this.finished) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.sampleFrame();
      });
    });
  }

  private sampleFrame() {
    if (document.visibilityState !== 'visible') return;
    const row = document.querySelector('[data-request-id="' + CSS.escape(this.id) + '"]');
    const shown = (el: Element | null) => {
      if (!el || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
        return false;
      const rect = el.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.right > 0 &&
        rect.bottom > 0 &&
        rect.left < innerWidth &&
        rect.top < innerHeight
      );
    };
    if (
      row &&
      (!this.first.has('frame.feedback') || !row.classList.contains('live')) &&
      shown(row)
    ) {
      this.once('frame.feedback');
      if (!row.classList.contains('live')) this.once('frame.complete');
    }
    if (row && !this.first.has('frame.text')) {
      const text =
        row.querySelector('.reply, .label') ??
        (row.getAttribute('data-status') === 'reply' ? row.querySelector('.message') : null);
      if (text?.textContent?.trim() && shown(text)) this.once('frame.text');
    }
    if (row && !this.first.has('frame.progress')) {
      const steps = row.querySelector('[data-testid=ai-steps], [data-testid=ai-lanes]');
      const activity = row.querySelector('[data-testid=ai-activity]');
      if (
        this.first.has('frame.text') ||
        shown(steps) ||
        (shown(activity) && !/^(thinking|starting|connecting)/i.test(activity!.textContent!.trim()))
      )
        this.once('frame.progress');
    }
  }

  // Fitting the patch and switching views can reveal a new item between AI events.
  // Discover new elements in the workspace and track just the ones created by this request.
  private watchCanvas() {
    const workspace = document.querySelector('[data-testid=workspace]');
    if (!workspace) return;
    const selector =
      '[data-testid=patch-view] [data-node], [data-testid=plugin-view] [data-widget]';
    const pending = new Set<Element>();
    const refresh = () => {
      styles.disconnect();
      intersections.disconnect();
      for (const el of pending) {
        if (el.isConnected && !this.first.has(marker(el))) intersections.observe(el);
        else pending.delete(el);
      }
    };
    // Vue Flow first measures the node with visibility:hidden. A visibility change
    // alone does not change the intersection, so sample again when its wrapper changes.
    const styles = new MutationObserver(refresh);
    const marker = (el: Element) => (el.hasAttribute('data-node') ? 'frame.node' : 'frame.control');
    const intersections = new IntersectionObserver(
      entries => {
        if (this.finished || document.visibilityState !== 'visible') return;
        for (const { target, intersectionRect } of entries) {
          if (
            !pending.has(target) ||
            !target.isConnected ||
            !intersectionRect.width ||
            !intersectionRect.height
          )
            continue;
          if (!target.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
            for (let el: Element | null = target; el && el !== workspace; el = el.parentElement)
              styles.observe(el, {
                attributes: true,
                attributeFilter: ['class', 'style', 'hidden'],
              });
            continue;
          }
          this.once(marker(target));
          refresh();
          break;
        }
        if (this.first.has('frame.node') && this.first.has('frame.control')) this.stopWatching?.();
      },
      { threshold: Number.EPSILON },
    );
    const track = (el: Element) => {
      const id = el.getAttribute('data-node') ?? el.getAttribute('data-widget');
      if (!id || !this.added.has(id)) return;
      if (this.first.has(marker(el))) return;
      pending.add(el);
      intersections.observe(el);
    };
    const changes = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches(selector)) track(node);
          for (const el of node.querySelectorAll(selector)) track(el);
        }
      }
      if (
        records.some(record => record.removedNodes.length) &&
        Array.from(pending).some(el => !el.isConnected)
      )
        refresh();
    });
    changes.observe(workspace, { childList: true, subtree: true });
    for (const el of workspace.querySelectorAll(selector)) track(el);
    document.addEventListener('visibilitychange', refresh);
    this.stopWatching = () => {
      changes.disconnect();
      styles.disconnect();
      intersections.disconnect();
      pending.clear();
      document.removeEventListener('visibilitychange', refresh);
    };
  }

  finish(status: string) {
    this.mark('complete', { status });
    this.observe();
    // A background window can suspend frames. Always finish the log without blocking the request.
    const end = () => {
      if (this.finished) return;
      this.finished = true;
      this.stopWatching?.();
      if (this.frame > 0) cancelAnimationFrame(this.frame);
      this.mark('summary');
    };
    const timer = setTimeout(end, 350);
    void nextTick(() => {
      if (this.finished || document.visibilityState !== 'visible') {
        clearTimeout(timer);
        return end();
      }
      // Allow the last edit to be measured and fitted before closing the log.
      if (
        this.stopWatching &&
        ((!this.first.has('frame.node') && document.querySelector('[data-testid=patch-view]')) ||
          (!this.first.has('frame.control') && document.querySelector('[data-testid=plugin-view]')))
      )
        return;
      requestAnimationFrame(() => {
        clearTimeout(timer);
        end();
      });
    });
  }
}
