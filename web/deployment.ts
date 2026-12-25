// The values a deployment of the browser editor gives its page: the work origins, the account
// service, where share links and the link to the desktop app go, and what it says about the data
// den-kit may send. The page's server writes them into the page's head (answerPage in
// web/answer.ts, and the local servers in web/vite-host.ts), and the page reads them here.
import { dataSettings, type DataSettings } from '../consent/settings.ts';

export interface Deployment {
  /** The work origins, with * where a work's label goes, or null when code parts are not offered. */
  work: string | null;
  /** The account service's origin, or null when accounts are not offered. */
  account: string | null;
  /** The origin that share links open. */
  share: string;
  /** The https page that offers the desktop app, or null when the editor links to none. */
  app: string | null;
  /** Who receives usage data and crash reports (consent/settings.ts), or null when none are sent. */
  data: DataSettings | null;
}

const NAMES = {
  work: 'den-kit-work-origin',
  account: 'den-kit-account-origin',
  share: 'den-kit-share-origin',
  app: 'den-kit-app-page',
  receiver: 'den-kit-data-receiver',
  contact: 'den-kit-data-contact',
  policy: 'den-kit-data-policy',
  crashReports: 'den-kit-crash-reports',
  crashEnvironment: 'den-kit-crash-environment',
} as const;

const escape = (value: string) =>
  value.replace(/[&"<>]/g, c => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]!);

/** The meta elements that carry a deployment's values, for the page's head. */
export function deploymentMeta({ work, account, share, app, data }: Deployment): string {
  const values: Record<keyof typeof NAMES, string | null> = {
    work,
    account,
    share,
    app,
    receiver: data?.receiver ?? null,
    contact: data?.contact ?? null,
    policy: data?.policy ?? null,
    crashReports: data?.crashReports?.dsn ?? null,
    crashEnvironment: data?.crashReports?.environment ?? null,
  };
  return (Object.keys(NAMES) as (keyof typeof NAMES)[])
    .flatMap(key => {
      const value = values[key];
      return value === null ? [] : [`<meta name="${NAMES[key]}" content="${escape(value)}">`];
    })
    .join('');
}

/** The deployment's values, as the page's server wrote them. */
export function readDeployment(document: Pick<Document, 'querySelector'>): Deployment {
  const read = (key: keyof typeof NAMES) =>
    document.querySelector<HTMLMetaElement>(`meta[name="${NAMES[key]}"]`)?.content || null;
  const share = read('share');
  if (!share) throw Error('The server of this page did not say which origin share links open.');
  return {
    work: read('work'),
    account: read('account'),
    share,
    app: read('app'),
    data: dataSettings({
      receiver: read('receiver'),
      contact: read('contact'),
      policy: read('policy'),
      crashReports: read('crashReports'),
      crashEnvironment: read('crashEnvironment'),
    }),
  };
}
