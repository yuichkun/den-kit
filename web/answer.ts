// The browser editor's origin, for a server that serves the web bundle's web/ folder: the editor
// page with the deployment's values in its head, and the page's files with the headers they need.
// Every response keeps the page cross-origin isolated (the pod needs SharedArrayBuffer). The page
// frames only the work origins, and the workers that run a work's code load only den-kit's scripts.
import { deploymentMeta } from './deployment.ts';
import { crashDsn, crashEnvironment, dataSettings, pageAddress } from '../consent/settings.ts';
import {
  compileWorkerPolicy,
  isCompileWorkerScript,
  WORKER_SCRIPTS,
} from '../src/sound/compile/worker-policy.ts';
import {
  canvasWorkerPolicy,
  isCanvasWorkerScript,
  CANVAS_WORKER_SCRIPTS,
} from '../src/screen/canvas-policy.ts';

/** One deployment's values, which the server passes in. */
export interface PageOrigins {
  /** The editor's own origin. */
  page: string;
  /** The work origins, with * where a work's label goes, or null to offer no code parts. */
  work: string | null;
  /** The account service's origin, or null to offer no accounts. */
  account: string | null;
  /** The origin that share links open. Left out or null, it is the editor's own. */
  share?: string | null;
  /** The https page that offers the desktop app. Left out or null, it is den-kit's release page. */
  app?: string | null;
  /**
   * What the page says about the data it may send (consent/settings.ts). Left out or null, the
   * page asks nothing and sends nothing. Usage data goes to the account service.
   */
  data?: {
    /** Who receives usage data and crash reports, as den-kit's question about data names them. */
    receiver: string;
    /** The email address a person writes to about their data. */
    contact: string;
    /** The address of the receiver's privacy policy: an https page. */
    policy: string;
    /** Where crash reports go, or null to send none. */
    crashReports: {
      /** The Sentry DSN. */
      dsn: string;
      /** The name of this deployment's environment in Sentry, such as `production` or `staging`. */
      environment: string;
    } | null;
  } | null;
}

/** The data settings as dataSettings() reads them, value by value. */
const given = (data: NonNullable<PageOrigins['data']>) => ({
  ...data,
  crashReports: data.crashReports?.dsn,
  crashEnvironment: data.crashReports?.environment,
});

export interface PageFiles {
  /**
   * A file relative to web/ in the web bundle, or null. `headers` holds the request's
   * conditional headers, so the response may be a 304.
   */
  file(path: string, headers: Headers): Promise<Response | null>;
}

const PAGE = 'index.html';
/** Paths of plain names joined with "/", like the files of the web build. */
const PLAIN = /^\/(?:[A-Za-z0-9._@+~-]+\/)*[A-Za-z0-9._@+~-]*$/;
const ISOLATION = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
  'x-content-type-options': 'nosniff',
};

function checkOrigins({ page, work, account, share, app, data }: PageOrigins) {
  const isOrigin = (value: string) => URL.parse(value)?.origin === value;
  if (
    !isOrigin(page) ||
    (account !== null && !isOrigin(account)) ||
    (share != null && !isOrigin(share)) ||
    (work !== null && !(/^https?:\/\/\*\.[^*]+$/.test(work) && isOrigin(work.replace('*', 'w'))))
  )
    throw Error(
      'answerPage needs origins: the page, the account service or null, share links or null, and the work origins with * for the label or null.',
    );
  if (app != null && !pageAddress(app))
    throw Error('answerPage needs the https page that offers the desktop app, or null.');
  if (
    data != null &&
    (!dataSettings(given(data)) ||
      (data.crashReports !== null &&
        !(crashDsn(data.crashReports.dsn) && crashEnvironment(data.crashReports.environment))))
  )
    throw Error(
      "answerPage needs, to send data: a receiver, an email address as the contact, the https address of the privacy policy, and for crash reports a Sentry DSN with the name of the deployment's environment, or null.",
    );
}

/** Answer a request to the browser editor's origin. */
export async function answerPage(
  request: Request,
  origins: PageOrigins,
  files: PageFiles,
): Promise<Response> {
  checkOrigins(origins);
  const headers = new Headers(ISOLATION);
  const empty = (status: number) => new Response(null, { status, headers });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('allow', 'GET, HEAD');
    return empty(405);
  }
  const head = request.method === 'HEAD';
  const { pathname } = new URL(request.url);
  if (
    !PLAIN.test(pathname) ||
    pathname.split('/').some(name => name === '.' || name === '..') ||
    (pathname !== '/' && pathname.endsWith('/'))
  )
    return empty(404);

  if (pathname === '/' || pathname === '/' + PAGE) {
    const file = await files.file(PAGE, new Headers());
    if (!file?.ok) return empty(404);
    const html = await file.text();
    const end = html.indexOf('</head>');
    if (end < 0) return empty(500);
    headers.set('content-type', 'text/html; charset=utf-8');
    headers.set('cache-control', 'no-cache');
    headers.set('content-security-policy', 'frame-src ' + (origins.work ?? "'none'"));
    const meta = deploymentMeta({
      ...origins,
      share: origins.share ?? null,
      app: pageAddress(origins.app),
      data: origins.data ? dataSettings(given(origins.data)) : null,
    });
    const page = html.slice(0, end) + meta + html.slice(end);
    return new Response(head ? null : page, { headers });
  }

  const conditional = new Headers();
  for (const name of ['if-none-match', 'if-modified-since']) {
    const value = request.headers.get(name);
    if (value !== null) conditional.set(name, value);
  }
  const file = await files.file(pathname.slice(1), conditional);
  if (!file || (!file.ok && file.status !== 304)) {
    void file?.body?.cancel();
    return empty(404);
  }
  const reply = new Headers(file.headers);
  reply.delete('content-security-policy');
  for (const [name, value] of headers) reply.set(name, value);
  const csp = isCompileWorkerScript(pathname)
    ? compileWorkerPolicy(origins.page, WORKER_SCRIPTS.build)
    : isCanvasWorkerScript(pathname)
      ? canvasWorkerPolicy(origins.page, CANVAS_WORKER_SCRIPTS.build)
      : null;
  if (csp) reply.set('content-security-policy', csp);
  if (head) void file.body?.cancel();
  return new Response(head ? null : file.body, {
    status: file.status,
    statusText: file.statusText,
    headers: reply,
  });
}
