// Local desktop diagnostics. Only fixed milestones and durations cross the bridge.
import { nextTick } from 'vue';

export let timingEnabled = false;
export function enableRequestTiming() {
  timingEnabled = true;
}

export type TimingPhase = 'validation' | 'compile';
type Send = (row: Record<string, unknown>) => void;

export class RequestTiming {
  private first = new Set<string>();
  private added = new Set<string>();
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

  edit(created: string[]) {
    this.mark('edit.applied');
    for (const id of created) this.added.add(id);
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
    if (!this.added.size) return;
    for (const [attr, mark] of [
      ['data-node', 'frame.node'],
      ['data-widget', 'frame.control'],
    ] as const) {
      if (this.first.has(mark)) continue;
      const view = attr === 'data-node' ? 'patch-view' : 'plugin-view';
      for (const el of document.querySelectorAll('[data-testid="' + view + '"] [' + attr + ']')) {
        if (this.added.has(el.getAttribute(attr)!) && shown(el)) {
          this.once(mark);
          break;
        }
      }
    }
  }

  finish(status: string) {
    this.mark('complete', { status });
    this.observe();
    // A background window can suspend frames. Always finish the log without blocking the request.
    const end = () => {
      if (this.finished) return;
      this.finished = true;
      if (this.frame > 0) cancelAnimationFrame(this.frame);
      this.mark('summary');
    };
    const timer = setTimeout(end, 250);
    void nextTick(() => {
      if (this.finished || document.visibilityState !== 'visible') {
        clearTimeout(timer);
        return end();
      }
      requestAnimationFrame(() => {
        clearTimeout(timer);
        end();
      });
    });
  }
}
