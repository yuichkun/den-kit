// Check the readout against the surface directly behind it in every plugin theme.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { html } from 'lit';
import { expect } from 'storybook/test';
import { contrastRatio, luminance } from '../contrast.ts';
import { DkKnob } from './knob.ts';
import { DkSlider } from './slider.ts';
import { partOf } from './story-gestures.ts';

export default { title: 'Controls/Value' } satisfies Meta;

// Pictures with light and dark areas, so a value cannot rely on the picture for contrast.
const picture =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" fill="white"/><path d="M50 6a44 44 0 0 1 0 88" fill="black"/></svg>',
  );
const light = (color: string) => {
  const [r, g, b] = color.match(/\d+/g)!.map(Number);
  return luminance(r, g, b);
};

export const Inside: StoryObj = {
  render: () => html`
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      ${['classic', 'cap', 'dot', 'image'].map(
        skin =>
          html`<dk-knob
            style="width:84px;height:96px"
            value="-12"
            min="-24"
            max="0"
            unit="dB"
            label=${skin}
            skin=${skin}
            params=${JSON.stringify({ value: 'inside', cap: skin === 'image' ? picture : undefined })}
          ></dk-knob>`,
      )}
      ${['bar', 'fader', 'image'].map(
        skin =>
          html`<dk-slider
            style="width:44px;height:160px"
            value="-12"
            min="-24"
            max="0"
            unit="dB"
            label=${skin}
            skin=${skin}
            params=${JSON.stringify({ value: 'inside', thumb: skin === 'image' ? picture : undefined })}
          ></dk-slider>`,
      )}
    </div>
  `,
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    const controls = canvasElement.querySelectorAll('dk-knob, dk-slider');
    await expect(controls).toHaveLength(7);
    for (const control of controls) {
      await expect(control).toBeInstanceOf(control.localName === 'dk-knob' ? DkKnob : DkSlider);
      const value = partOf(control, '.inside');
      await expect(value).toBeVisible();
      await expect(value.textContent).toBe('-12.0 dB');
      const style = getComputedStyle(value);
      const face = partOf(control, '.face');
      const background = face ? getComputedStyle(face).fill : style.backgroundColor;
      await expect(contrastRatio(light(style.color), light(background))).toBeGreaterThanOrEqual(
        4.5,
      );
      await expect(value.scrollWidth).toBeLessThanOrEqual(value.clientWidth + 1);
      await expect(value.scrollHeight).toBeLessThanOrEqual(value.clientHeight + 1);
      if (face) {
        // Even when the pointer turns, the text stays within the flat centre of the dial.
        const box = value.getBoundingClientRect();
        await expect(Math.hypot(box.width, box.height)).toBeLessThanOrEqual(
          face.getBoundingClientRect().width,
        );
      }
      control.setAttribute('value', '-0.125');
      await expect(value.textContent).toBe('-0.125 dB');
      await expect(value.scrollWidth).toBeLessThanOrEqual(value.clientWidth + 1);
      control.setAttribute('value', '-12');
    }
  },
};
