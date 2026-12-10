// On/off switch (toggle) or momentary button (`momentary`), moved by den-kit's
// switch and button behaviors (rule 6 in src/behaviors/index.ts).
// Skins: button (a labelled button that lights), footswitch (a round metal stomp
// switch, optional LED), switch (a lever or slide with ON/OFF when they fit), image (off/on pictures).
import { Button, Switch, listen } from '../../behaviors/index.ts';
import { BASE_CSS, DkElement, col, escapeHtml, safeUrl } from './base.ts';

export class DkToggle extends DkElement {
  static observedAttributes = ['value', 'label', 'momentary', 'skin', 'params'];
  protected static override readonly painted = ['value'];
  get value() {
    return this.getAttribute('value') === 'true' || this.getAttribute('value') === '1';
  }
  // Vue sets `value` as a property (the element has one), so it must land in the attribute.
  set value(v: boolean) {
    const x: unknown = v;
    this.setAttribute('value', String(x === true || x === 'true' || x === '1'));
  }
  private readonly button = new Button();
  private readonly switch = new Switch();
  private stopListening: (() => void) | null = null;
  constructor() {
    super();
    for (const behavior of [this.button, this.switch])
      behavior.events.on(e => {
        if (e.type === 'begin') this.holding = true;
        else if (e.type === 'value') {
          this.setAttribute('value', String(e.value));
          this.paint();
          this.emit('input', e.value);
        } else {
          this.ended();
          this.emit('change', this.value);
        }
      });
  }
  private get kind() {
    return ['button', 'footswitch', 'switch', 'image'].includes(this.skinName)
      ? this.skinName
      : 'button';
  }

  protected build() {
    const momentary = this.hasAttribute('momentary'),
      params = this.readParams(),
      kind = this.kind;
    const label = this.getAttribute('label') ?? (momentary ? 'Push' : 'On/Off');
    let body: string;
    if (kind === 'footswitch') {
      const metal = col(params.metal, '#c9ccd1');
      body = `<div class="fs">${this.p(params, 'led', !momentary) ? '<span class="led"></span>' : ''}<span part="button" class="press"><svg viewBox="0 0 40 40"><defs><radialGradient id="dome" cx="40%" cy="35%" r="70%"><stop offset="0" style="stop-color:color-mix(in srgb, ${metal} 55%, #fff)"/><stop offset=".55" style="stop-color:${metal}"/><stop offset="1" style="stop-color:color-mix(in srgb, ${metal} 55%, #000)"/></radialGradient></defs>
        <polygon points="20,1.5 36,10.75 36,29.25 20,38.5 4,29.25 4,10.75" style="fill:color-mix(in srgb, ${metal} 70%, #000)"/><circle cx="20" cy="20" r="13.5" style="fill:color-mix(in srgb, ${metal} 40%, #000)"/><circle class="dome" cx="20" cy="20" r="11.5" style="fill:url(#dome)"/></svg></span>${this.p(params, 'label', 'bottom') !== 'none' ? `<div class="label" part="label">${escapeHtml(label)}</div>` : ''}</div>`;
    } else if (kind === 'switch') {
      const slide = this.p(params, 'style', 'lever') === 'slide';
      body = `<div class="sw">${this.p(params, 'label', 'bottom') === 'top' ? `<div class="label" part="label">${escapeHtml(label)}</div>` : ''}<div class="row"><span class="txt on-t">${escapeHtml(this.p(params, 'onText', 'ON'))}</span><span part="button" class="${slide ? 'slide' : 'lever'}"><i></i></span><span class="txt off-t">${escapeHtml(this.p(params, 'offText', 'OFF'))}</span></div>${this.p(params, 'label', 'bottom') === 'bottom' ? `<div class="label" part="label">${escapeHtml(label)}</div>` : ''}</div>`;
    } else if (kind === 'image') {
      const off = safeUrl(params.off),
        on = safeUrl(params.on);
      body = `<span part="button" class="imgbtn">${off ? `<img class="off" src="${off}" alt="" draggable="false">` : ''}${on ? `<img class="on" src="${on}" alt="" draggable="false">` : ''}${!off && !on ? `<span class="caption">${escapeHtml(label)}</span>` : ''}</span>`;
    } else
      body = `<span part="button" class="plain"><span class="caption">${escapeHtml(label)}</span></span>`;
    const on = col(params.on, 'var(--dk-accent,#5ec4ff)');
    this.root.innerHTML = `<style>${BASE_CSS}
      :host{container-type:size}
      [part=button]{display:block;box-sizing:border-box;font:inherit;color:inherit;text-align:center;cursor:pointer;padding:0;border:0;background:none}
      .plain,.imgbtn{display:flex;align-items:center;justify-content:center;overflow:hidden}
      .caption{max-width:100%;max-height:100%;overflow:hidden;text-overflow:ellipsis}
      .plain{width:100%;height:100%;border-radius:${this.p(params, 'radius', 6)}px;border:1px solid var(--dk-track,#3a3f48);color:var(--dk-label-color,var(--dk-fg));font-family:var(--dk-label-font,var(--dk-font));letter-spacing:var(--dk-label-spacing,0);text-transform:var(--dk-label-case,none)}
      .plain.on{background:${on};border-color:${on};color:var(--dk-bg,#14161a)}
      .fs,.sw{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:min(4px,4cqmin);overflow:hidden}
      .label{max-width:100%;font-size:min(1em,max(7px,22cqmin))}
      @container (height < 16px){.label{display:none}}
      .fs .press{flex:1;min-height:0;aspect-ratio:1;max-width:100%}
      .fs svg{width:100%;height:100%;display:block;filter:drop-shadow(0 2px 3px #000a)}
      .fs .dome{transition:transform .06s}
      .fs.on .dome, .fs.held .dome{transform:scale(.93);transform-origin:20px 20px;filter:brightness(.92)}
      .led{width:min(12px,16cqmin);aspect-ratio:1;border-radius:50%;flex:none;background:color-mix(in srgb, ${col(params.ledColor, '#ff3b30')} 22%, #111);box-shadow:inset 0 1px 2px #0009}
      .fs.on .led{background:${col(params.ledColor, '#ff3b30')};box-shadow:0 0 6px 2px ${col(params.ledColor, '#ff3b30')}, inset 0 -1px 2px #0006}
      .row{display:flex;align-items:center;gap:6px;width:max-content;height:42px;min-height:0;font-size:max(7px,.85em);line-height:1.2}
      .row.no-text .txt{display:none}
      .txt{white-space:nowrap;color:var(--dk-label-color,var(--dk-fg));font-family:var(--dk-label-font,var(--dk-font));letter-spacing:.05em}
      .sw.on .on-t, .sw:not(.on) .off-t{font-weight:700;text-decoration:underline 2px ${on};text-underline-offset:3px}
      .lever{aspect-ratio:22/30;height:calc(100% * 30 / 42);max-width:100cqw;border-radius:5px;background:linear-gradient(#555,#222);position:relative;box-shadow:inset 0 1px 1px #fff3, 0 2px 3px #000a}
      .lever i{position:absolute;left:calc(100% * 8 / 22);width:calc(100% * 6 / 22);height:calc(100% * 16 / 30);border-radius:3px;background:linear-gradient(90deg,#999,#eee,#999);top:-20%;transition:top .08s}
      .sw:not(.on) .lever i{top:calc(100% * 20 / 30)}
      .slide{aspect-ratio:38/18;height:min(100%,18px);max-width:100cqw;border-radius:9px;background:var(--dk-track,#333);position:relative;box-shadow:inset 0 1px 3px #000a}
      .slide i{position:absolute;top:calc(100% * 2 / 18);left:calc(100% * 2 / 38);width:calc(100% * 14 / 38);height:calc(100% * 14 / 18);border-radius:50%;background:var(--dk-knob,#eee);transition:left .08s}
      .sw.on .slide{background:${on}}
      .sw.on .slide i{left:calc(100% * 22 / 38)}
      .imgbtn{width:100%;height:100%;position:relative}
      .imgbtn img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none}
      .imgbtn .on{display:none}
      .imgbtn.on .on{display:block}
      .imgbtn.on .off{display:none}
      </style>${body}`;
    // The control itself takes the focus and is the switch or button for assistive technology: what
    // it draws holds no control of its own.
    const button = this.$<HTMLElement>('[part=button]');
    const behavior = momentary ? this.button : this.switch;
    const follow = () => {
      if (!momentary) this.switch.set(this.value);
    };
    this.stopListening?.();
    this.stopListening = listen(
      this,
      {
        pointerDown: () => {
          follow();
          behavior.pointerDown();
        },
        pointerUp: () => {
          if (momentary) this.button.pointerUp();
        },
        keyDown: input => {
          follow();
          return behavior.keyDown(input);
        },
        keyUp: input => (momentary ? this.button.keyUp(input) : false),
        releaseAll: () => {
          if (momentary) this.button.releaseAll();
        },
      },
      { target: button },
    );
    this.setAttribute('role', momentary ? 'button' : 'switch');
    this.setAttribute('aria-label', label);
    this.paint();
  }

  override fitText() {
    super.fitText();
    const caption = this.$<HTMLElement>('.caption');
    if (caption) this.fit(caption);
    const led = this.$<HTMLElement>('.led');
    if (led) {
      led.hidden = false;
      const press = getComputedStyle(this.$<HTMLElement>('.press'));
      led.hidden = Math.min(parseFloat(press.width), parseFloat(press.height)) < 20;
    }
    this.fitSwitchText();
  }

  private fitSwitchText() {
    const row = this.$<HTMLElement>('.row');
    if (!row) return;
    row.classList.remove('no-text');
    row.style.fontSize = '';
    const room = parseFloat(getComputedStyle(row.parentElement!).width);
    const style = getComputedStyle(row);
    const width = parseFloat(style.width);
    const height = parseFloat(style.height);
    const size = parseFloat(style.fontSize);
    if (width > room || parseFloat(style.lineHeight) > height) {
      // Measure the pair together: the button keeps its size, and either word can be the bold one.
      row.style.fontSize = '7px';
      const minimum = parseFloat(style.width);
      if (minimum > room || parseFloat(style.lineHeight) > height) {
        row.classList.add('no-text');
      } else if (width > minimum) {
        const fraction = Math.min(1, (room - minimum) / (width - minimum));
        row.style.fontSize = `${Math.min(height / 1.2, 7 + fraction * (size - 7))}px`;
        if (parseFloat(style.width) > room) row.style.fontSize = '7px';
      }
    }
  }

  protected paint() {
    const on = this.value;
    const button = this.$<HTMLElement>('[part=button]');
    this.setAttribute(this.hasAttribute('momentary') ? 'aria-pressed' : 'aria-checked', String(on));
    button?.classList.toggle('on', on);
    this.$<HTMLElement>('.fs')?.classList.toggle('on', on);
    const sw = this.$<HTMLElement>('.sw');
    if (sw && sw.classList.contains('on') !== on) {
      sw.classList.toggle('on', on);
      this.fitSwitchText();
    }
  }
}
