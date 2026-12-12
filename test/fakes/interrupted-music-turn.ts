// Leave a durable turn at a committed editor call, as if the app stopped.
import { ConversationEngine } from '../../bridge/pi/engine.ts';
import { musicProvider } from './music-provider.ts';
const engine = new ConversationEngine(process.argv[2]!, () =>
  musicProvider(() => [{ type: 'toolCall', id: 'read', name: 'kit_get_patch', arguments: {} }]),
);
let thread = '';
engine.start(
  {
    id: 'first',
    text: 'Describe the oscillator.',
    instructions: 'Describe the sound.',
    workspace: false,
  },
  {
    route: 'ollama',
    catalog: [{ id: 'studio', name: 'Studio', images: false, contextWindow: 32000 }],
  },
  { model: 'studio', effort: '', speed: '' },
  {
    event: event => {
      if (event.kind === 'thread') thread = event.thread;
    },
    call: () => process.send!({ thread }, () => process.exit(0)),
  },
);
