// The web host's AI, in the page: the bridge client of the desktop app, pointed at
// the gate on the page's own server (web/ai-server.ts). A person gets access as a
// link that ends in #code=…; a fragment is never sent to a server, so the code
// reaches only the gate, inside the socket. The page keeps the code in its local
// storage, which the workers that run a work's code here cannot read, and takes
// it out of the address.
// Without a code, or on a server without the gate, the page has no AI and asks
// nobody for one.
import type { AI, AIWording, LlmError } from '../src/host/ai.ts';
import { BridgeClient } from '../desktop/page/bridge-client.ts';

const STORED = 'den-kit-web-ai-code';
const AI_PATH = '/__kit/ai';

function accessCode(): string | null {
  const given = new URLSearchParams(location.hash.slice(1)).get('code');
  try {
    if (given) {
      localStorage.setItem(STORED, given);
      history.replaceState(null, '', location.pathname + location.search);
    }
    return given ?? localStorage.getItem(STORED);
  } catch {
    return given;
  }
}

function failure(error: LlmError | undefined): string {
  switch (error?.code) {
    case 'limit':
      return 'You have used all the AI requests that come with your link. You can keep editing by hand.';
    case 'closed':
      return 'AI is closed for now. You can keep editing by hand.';
    case 'busy':
    case 'duplicate':
      return 'AI is busy. Wait for the request that is running, or try again in a moment.';
    case 'starting':
      return 'AI is starting. Try again in a moment.';
    default:
      return 'AI could not complete this request. Try sending it again.';
  }
}

/** What people on the web read about the AI, worded as docs/design-system.md#what-the-screens-say says. */
export function webWording(refused: () => boolean): AIWording {
  return {
    technical: false,
    unavailable: (online, status) =>
      refused()
        ? 'Your link no longer gives access to AI. Ask whoever gave it to you for a new one.'
        : !online
          ? 'The AI connection was lost. Click the AI status to reconnect, then send your request again.'
          : status?.state === 'starting'
            ? 'AI is starting. Try again in a moment.'
            : 'AI is closed for now. You can keep editing by hand.',
    failure: error => ({ message: failure(error) }),
    stopped: () => 'Stopped.',
    activity: what => (what === 'blocked' ? 'Skipped an unsupported AI action.' : null),
    retrying: () => 'Connection lost. Retrying…',
    skippedQuestion: null,
  };
}

/** The AI for this page, or null when it has no access code or its server has no gate. */
export async function webAI(): Promise<AI | null> {
  const code = accessCode();
  if (!code) return null;
  try {
    const res = await fetch(AI_PATH, { cache: 'no-store' });
    if (!res.ok || typeof ((await res.json()) as { protocol?: unknown }).protocol !== 'number')
      return null;
  } catch {
    return null;
  }
  const client: BridgeClient = new BridgeClient({
    token: code,
    wording: webWording(() => client.state.value === 'refused'),
    // A refused code stays refused: there is nowhere to read another from.
    fetchToken: () => Promise.resolve(null),
  });
  return client;
}
