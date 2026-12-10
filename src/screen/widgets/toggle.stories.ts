// The switch and the momentary button in Storybook (both are dk-toggle; `momentary` makes the
// button): each skin (the image skin needs pictures), and den-kit's button behaviors tried on the
// real control. The rules are in src/behaviors/index.ts; test/unit/behaviors checks each in detail.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html, nothing } from 'lit';
import { expect, fn, userEvent } from 'storybook/test';
import { SKINS } from '../../work/skins.ts';
import { partOf, pointer } from './story-gestures.ts';
import { DkToggle } from './toggle.ts';

interface Args {
  value: boolean;
  momentary: boolean;
  label: string;
  skin: string;
  onInput: (e: Event) => void;
  onChange: (e: Event) => void;
}

const toggleOf = (canvas: HTMLElement) => canvas.querySelector('dk-toggle') as DkToggle;

const meta = {
  title: 'Controls/Switch and button',
  component: 'dk-toggle',
  args: {
    value: false,
    momentary: false,
    label: 'Bypass',
    skin: 'switch',
    onInput: fn(),
    onChange: fn(),
  },
  argTypes: {
    skin: {
      control: 'select',
      options: [
        ...new Set(
          SKINS.filter(s => ['toggle', 'button'].includes(s.control) && s.name !== 'image').map(
            s => s.name,
          ),
        ),
      ],
    },
  },
  render: a =>
    html`<dk-toggle
      style="display:block;width:88px;height:88px"
      value=${String(a.value)}
      ?momentary=${a.momentary}
      label=${a.label || nothing}
      skin=${a.skin}
      @input=${a.onInput}
      @change=${a.onChange}
    ></dk-toggle>`,
} satisfies Meta<Args>;

export default meta;
type Story = StoryObj<Args>;

export const Switch: Story = {};
export const SwitchAsButton: Story = { args: { skin: 'button' } };
export const SwitchAsFootswitch: Story = { args: { skin: 'footswitch' } };
export const Button: Story = { args: { momentary: true, label: 'Push', skin: 'button' } };
export const ButtonAsFootswitch: Story = {
  args: { momentary: true, label: 'Push', skin: 'footswitch' },
};

/** The inserted switch size, alongside two narrower neighbors on the same panel. */
export const CompactSkins: Story = {
  render: () =>
    html`<div style="display:flex;align-items:center">
      <dk-toggle style="width:90px;height:44px" label="Drive" skin="footswitch"></dk-toggle>
      <dk-toggle style="width:90px;height:44px" label="Boost" skin="switch"></dk-toggle>
      <dk-toggle style="width:48px;height:28px" label="A" skin="switch"></dk-toggle>
      <dk-toggle
        style="width:48px;height:28px"
        label="B"
        skin="switch"
        params='{"style":"slide"}'
      ></dk-toggle>
    </div>`,
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    const controls = [...canvasElement.querySelectorAll<DkToggle>('dk-toggle')];
    const [foot, lever, , slide] = controls;
    const led = partOf(foot!, '.led');
    const press = partOf(foot!, '.press');
    const frame = () =>
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    for (const on of [true, false]) {
      for (const control of controls) control.value = on;
      await frame();
      await Promise.all(
        controls.flatMap(
          control =>
            partOf(control, 'i')
              ?.getAnimations()
              .map(animation => animation.finished) ?? [],
        ),
      );
      const outside: string[] = [];
      for (const control of controls) {
        const box = control.getBoundingClientRect();
        for (const part of control.shadowRoot!.querySelectorAll(
          '.led, [part=button], i, .label, .txt',
        )) {
          for (const rect of part.getClientRects()) {
            if (
              rect.left < box.left - 0.02 ||
              rect.top < box.top - 0.02 ||
              rect.right > box.right + 0.02 ||
              rect.bottom > box.bottom + 0.02
            )
              outside.push(`${control.getAttribute('label')}: ${part.className || part.tagName}`);
          }
        }
        await expect(partOf(control, '[part=button]')).toBeVisible();
        await expect(partOf(control, '.label')).toBeVisible();
      }
      await expect(outside).toEqual([]);
      await expect(led).toBeVisible();
      await expect(Math.min(press.offsetWidth, press.offsetHeight)).toBeGreaterThanOrEqual(20);
      await expect(partOf(lever!, '.on-t')).toBeVisible();
      await expect(partOf(lever!, '.off-t')).toBeVisible();
      await expect(partOf(slide!, '.on-t')).not.toBeVisible();
      await expect(partOf(slide!, '.off-t')).not.toBeVisible();
    }
    foot!.style.height = '28px';
    slide!.style.width = '120px';
    await frame();
    await expect(led).not.toBeVisible();
    await expect(partOf(slide!, '.off-t')).toBeVisible();
    foot!.style.height = '44px';
    slide!.style.width = '48px';
    await frame();
    await expect(led).toBeVisible();
    await expect(partOf(slide!, '.off-t')).not.toBeVisible();
  },
};

export const CompactButtonLabels: Story = {
  render: () =>
    html`<div style="display:flex">
      ${['button', 'image'].map(skin => html`<dk-toggle style="width:48px;height:28px" skin=${skin} label="Overdrive"></dk-toggle>`)}
    </div>`,
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    for (const control of canvasElement.querySelectorAll('dk-toggle')) {
      const caption = partOf(control, '.caption');
      await expect(caption).toBeVisible();
      await expect(caption.clientWidth).toBeLessThanOrEqual(control.clientWidth);
      await expect(caption.scrollWidth).toBeLessThanOrEqual(caption.clientWidth + 1);
      await expect(control).toHaveAccessibleName('Overdrive');
    }
  },
};

/** Rule 6: a switch changes each time it is pressed; Space presses it too. */
export const SwitchPressed: Story = {
  play: async ({ canvasElement }) => {
    const toggle = toggleOf(canvasElement);
    const button = partOf(toggle, '[part=button]');
    pointer(button, 'pointerdown', [10, 10]);
    pointer(button, 'pointerup', [10, 10]);
    await expect(toggle.value).toBe(true);
    toggle.focus();
    await userEvent.keyboard(' ');
    await expect(toggle.value).toBe(false);
  },
};

/** Rule 6: a button is on only while it is pressed, by the pointer or by Enter. */
export const ButtonHeld: Story = {
  args: { momentary: true, label: 'Push', skin: 'button' },
  play: async ({ canvasElement }) => {
    const toggle = toggleOf(canvasElement);
    const button = partOf(toggle, '[part=button]');
    pointer(button, 'pointerdown', [10, 10]);
    await expect(toggle.value).toBe(true);
    pointer(button, 'pointerup', [10, 10]);
    await expect(toggle.value).toBe(false);
    // One keyboard for the press and the release: it knows Enter is held.
    const keyboard = userEvent.setup();
    toggle.focus();
    await keyboard.keyboard('{Enter>}');
    await expect(toggle.value).toBe(true);
    await keyboard.keyboard('{/Enter}');
    await expect(toggle.value).toBe(false);
  },
};
