// The plugin view (PluginView.vue) in Storybook: den-kit's bar and stage around a work's plugin
// screen, which keeps the work's own look in every theme, and in Edit the plugin's inspector
// (plugin/PluginInspector.vue) beside it, as in the window.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h, ref } from 'vue';
import type { ColourPreview } from './plugin/colour-preview.ts';
import { catalog } from '../sound/blocks/index.ts';
import { WORKS } from '../screen/showcase/index.ts';
import PluginInspector from './plugin/PluginInspector.vue';
import PluginView from './PluginView.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';

const acid = () => WORKS.find(w => w.id === 'acid')!.build(catalog);

const meta = {
  id: 'editor-plugin',
  title: 'Editor/UI',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** Playing the Contour work: its plugin screen scaled to the view. */
export const Play: Story = {
  render: () =>
    mount(storySession(acid()), () =>
      h('div', { class: 'main wide', style: 'height:100vh' }, [
        h('div', { class: 'workspace' }, [h(PluginView, { edit: false })]),
      ]),
    ),
};

const edit = (selected: string[]): Story => ({
  render: () => {
    const session = storySession(acid());
    session.select(selected);
    const preview = ref<ColourPreview | null>(null);
    return mount(session, () =>
      h('div', { class: 'main', style: 'height:100vh' }, [
        h('div', { class: 'sidebar' }, [
          h(PluginInspector, {
            onPreviewColor: (color: ColourPreview | null) => (preview.value = color),
          }),
        ]),
        h('div', { class: 'workspace' }, [
          h(PluginView, { edit: true, previewColor: preview.value }),
        ]),
      ]),
    );
  },
});

/** Editing the keys, with their handles and settings. */
export const Edit = edit(['keys1']);

/** The plugin's palette. Hover over a colour to highlight just the parts painted with it. */
export const Palette = edit([]);
