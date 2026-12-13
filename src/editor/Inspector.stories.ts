// The patch's inspector (Inspector.vue) in Storybook, in the shell's sidebar: a selected module
// and its settings, a module with a problem, and a part's use.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { expect, userEvent, within } from 'storybook/test';
import { h } from 'vue';
import { catalog } from '../sound/blocks/index.ts';
import { WORKS } from '../screen/showcase/index.ts';
import { applyIntents } from '../work/ops.ts';
import { starter } from '../work/starters.ts';
import Inspector from './Inspector.vue';
import type { KitSession } from './session.ts';
import { editorParameters, mount, storySession } from './story-frame.ts';

/** The inspector of the session `open` makes, in the sidebar's place in the window. */
const sidebar = (open: () => KitSession, width = 'var(--inspector-w)'): StoryObj => ({
  render: () =>
    mount(
      open(),
      () => h('div', { class: 'sidebar' }, [h(Inspector)]),
      `display:grid;grid-template:100vh / ${width}`,
    ),
});

const meta = {
  title: 'Editor/Inspector',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** The filter of the Bass starter: what it does, how many copies run, and its inputs. */
export const Module: Story = sidebar(() => {
  const session = storySession(starter('bass', catalog));
  session.select(['filter1']);
  return session;
});

/** The module guide and an input hint can be read together without editing the patch. */
export const Help: Story = {
  ...Module,
  play: async ({ canvasElement }) => {
    const inspector = within(canvasElement);
    const guide = inspector.getByTestId('module-guide');
    await expect(inspector.getByText(/Lower the cutoff/)).toBeVisible();
    await expect(guide).not.toHaveAttribute('open');
    await userEvent.click(inspector.getByText('How it works'));
    await expect(guide).toHaveAttribute('open');
    const resonance = inspector.getByRole('button', { name: 'About resonance' });
    await userEvent.click(resonance);
    await expect(resonance).toHaveAttribute('aria-expanded', 'true');
    await expect(inspector.getByText(/more pronounced peak/)).toBeVisible();
    await userEvent.click(inspector.getByRole('button', { name: 'About cutoff' }));
    await expect(resonance).toHaveAttribute('aria-expanded', 'false');
    await expect(inspector.getByText(/Connected to cut1.out/)).toBeVisible();
    await expect(guide).toHaveAttribute('open');
  },
};

/** Long parameter names, units, and both action columns at the narrowest width. */
export const Dynamics: Story = sidebar(() => {
  const { doc, created } = applyIntents(
    starter('bass', catalog),
    [{ op: 'addNode', node: { type: 'den.dynamics', values: { thresholdDb: -39.87 } } }],
    catalog,
  );
  const session = storySession(doc);
  session.select(created);
  return session;
}, '270px');

/** An oscillator with sixteen copies and a pitch cable from Voice In. */
function copies() {
  const session = storySession(starter('bass', catalog));
  session.commit([{ op: 'setCount', node: 'osc1', count: 16 }]);
  session.select(['osc1']);
  return session;
}

export const Copies: Story = sidebar(copies);

/** The pattern choices fit at minimum width and take no space when closed. */
export const SpreadOptions: Story = {
  ...sidebar(copies, '270px'),
  play: async ({ canvasElement }) => {
    const panel = within(canvasElement).getByTestId('stack-section');
    const button = panel.querySelector<HTMLButtonElement>('[data-spread-kind=frequency]')!;
    await expect(panel.querySelector('[data-bars]')).toBeNull();
    await userEvent.click(button);
    await expect(panel.querySelectorAll('[data-kind]')).toHaveLength(5);
    await expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
    await expect(panel.querySelector('[data-kind=same]')).toHaveAttribute('aria-pressed', 'true');
  },
};

/** A codebox with no code yet: the button that opens its code, and the problem. */
export const Problem: Story = sidebar(() => {
  const { doc, created } = applyIntents(
    starter('bass', catalog),
    [{ op: 'addNode', node: { type: 'kit.codebox', code: '', pos: { x: 348, y: 312 } } }],
    catalog,
  );
  const session = storySession(doc);
  session.select(created);
  return session;
});

/** One use of a part: the part's name and actions, and this use's own values. */
export const PartUse: Story = sidebar(() => {
  const session = storySession(WORKS.find(w => w.id === 'supersaw')!.build(catalog));
  session.select(['saw1']);
  return session;
});
