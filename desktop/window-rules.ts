// The desktop window's rules outside the frame's CSP: disable DNS prefetching,
// block UDP and proxy WebRTC's TCP except to allowed hosts, keep code parts on
// their origin, grant devices by origin, and give a video of the window to
// den-kit's own page alone. The server has no part in grants.
import type { App, Session, WebContents } from 'electron';
import { createServer } from 'node:net';
import { BOOT_PATH } from '../sandbox/paths.ts';
import { isLocalWorkHost } from '../sandbox/node.ts';
import { validOrigin } from '../sandbox/policy.ts';
import type { Allowed } from '../src/host/index.ts';
import { allowedPermission, workPermission } from './permissions.ts';

/** Before the app is ready: the switches that hold for every page. */
export function beforeReady(app: App) {
  app.commandLine.appendSwitch('blink-settings', 'dnsPrefetchingEnabled=false');
}

export const AUTOPLAY_POLICY = 'document-user-activation-required';

export function proxyConfig(refusePort: number, appOrigin: string, direct: readonly string[]) {
  const { host, port } = new URL(appOrigin);
  return {
    proxyRules: `http=127.0.0.1:${refusePort};https=127.0.0.1:${refusePort}`,
    // Subtract Chromium's implicit local exceptions before adding the editor,
    // its WebSocket bridge and the work frames on the app's port.
    proxyBypassRules: [
      '<-loopback>',
      appOrigin,
      `ws://${host}`,
      `http://*.localhost:${port}`,
      ...direct,
    ].join(','),
  };
}

function workOrigin(url: string, appOrigin: string) {
  const u = URL.parse(url);
  return u?.protocol === 'http:' && isLocalWorkHost(u.host, new URL(appOrigin).port)
    ? u.origin
    : null;
}

/** Keep a work's frame on its origin, including while its grants are being removed. */
export function mayNavigate(
  grants: ReadonlyMap<string, Allowed>,
  from: { url: string; origin: string },
  url: string,
  own: { origin: string; hosts: readonly string[] },
): boolean {
  const current = workOrigin(from.origin, own.origin) ?? workOrigin(from.url, own.origin);
  const target = URL.parse(url);
  if (!target) return false;
  if (current) return target.origin === current;
  if (url === 'about:blank' || url === 'about:srcdoc') return true;
  if (target.origin === own.origin || grants.has(target.origin)) return true;
  // A boot frame also clears an abandoned origin on startup, without any grants.
  if (workOrigin(url, own.origin)) return target.pathname === BOOT_PATH;
  return (
    target.protocol === 'https:' &&
    own.hosts.some(h =>
      h.startsWith('*.') ? target.hostname.endsWith(h.slice(1)) : target.hostname === h,
    )
  );
}

export async function applyWindowRules(options: {
  session: Session;
  contents: WebContents;
  appOrigin: string;
  /** The hosts den-kit's own page connects to directly (`*.` for subdomains). */
  direct: readonly string[];
}) {
  const { session, contents, appOrigin, direct } = options;
  const grants = new Map<string, Allowed>();
  const refuse = createServer(socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    refuse.once('error', reject);
    refuse.listen(0, '127.0.0.1', resolve);
  });
  const port = (refuse.address() as { port: number }).port;
  function rules() {
    const hosts = new Set(direct);
    for (const { origins } of grants.values()) {
      for (const origin of origins) {
        const safe = validOrigin(origin);
        if (safe) hosts.add(new URL(safe).hostname);
      }
    }
    return session.setProxy(proxyConfig(port, appOrigin, [...hosts]));
  }
  await rules();
  // The editor can disappear before its permission revocations arrive.
  function revokeAll() {
    if (!grants.size) return;
    grants.clear();
    void rules();
  }
  contents.on('did-navigate', revokeAll);
  contents.on('render-process-gone', revokeAll);
  contents.once('destroyed', () => {
    revokeAll();
    refuse.close();
  });
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.on('will-frame-navigate', event => {
    if (event.isMainFrame) return;
    const frame = event.frame;
    if (!frame || !mayNavigate(grants, frame, event.url, { origin: appOrigin, hosts: direct }))
      event.preventDefault();
  });
  function permitted(url: string, name: string, mainFrame: boolean, media: string[]) {
    if (mainFrame) return allowedPermission(appOrigin, url, name, mainFrame);
    const origin = workOrigin(url, appOrigin);
    const allowed = origin && grants.get(origin);
    return !!allowed && workPermission(allowed.devices, name, media);
  }
  session.setPermissionCheckHandler(
    (wc, name, origin, details) =>
      wc === contents &&
      permitted(
        details.requestingUrl ?? origin,
        name,
        details.isMainFrame,
        details.mediaType && details.mediaType !== 'unknown' ? [details.mediaType] : [],
      ),
  );
  session.setPermissionRequestHandler((wc, name, callback, details) =>
    callback(
      wc === contents &&
        permitted(
          details.requestingUrl,
          name,
          details.isMainFrame,
          'mediaTypes' in details ? (details.mediaTypes ?? []) : [],
        ),
    ),
  );
  // A video of the display is the window itself, and only for den-kit's own page: a frame inside it that
  // asked would get the whole window, with den-kit around its own part.
  session.setDisplayMediaRequestHandler((request, callback) => {
    const frame = request.frame;
    const own =
      !!frame && frame === contents.mainFrame && URL.parse(frame.url)?.origin === appOrigin;
    callback(own ? { video: frame } : null);
  });
  return function permissions(value: unknown) {
    const { origin, allowed } = value as { origin: string; allowed: Allowed | null };
    if (typeof origin !== 'string' || workOrigin(origin, appOrigin) !== origin)
      throw new Error('Invalid work origin.');
    if (allowed === null) grants.delete(origin);
    else {
      if (!Array.isArray(allowed.origins) || !Array.isArray(allowed.devices))
        throw new Error('Invalid work permissions.');
      grants.set(origin, { origins: allowed.origins, devices: allowed.devices });
    }
    return rules();
  };
}
