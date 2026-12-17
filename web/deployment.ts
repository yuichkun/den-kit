// The values a deployment of the browser editor gives its page: the work origins and the account
// service. The page's server writes them into the page's head (answerPage in web/answer.ts, and
// the local servers in web/vite-host.ts), and the page reads them here.
export interface Deployment {
  /** The work origins, with * where a work's label goes, or null when code parts are not offered. */
  work: string | null;
  /** The account service's origin, or null when accounts are not offered. */
  account: string | null;
}

const NAMES: Record<keyof Deployment, string> = {
  work: 'den-kit-work-origin',
  account: 'den-kit-account-origin',
};

const escape = (value: string) =>
  value.replace(/[&"<>]/g, c => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]!);

/** The meta elements that carry a deployment's values, for the page's head. */
export function deploymentMeta(deployment: Deployment): string {
  return (Object.keys(NAMES) as (keyof Deployment)[])
    .flatMap(key => {
      const value = deployment[key];
      return value === null ? [] : [`<meta name="${NAMES[key]}" content="${escape(value)}">`];
    })
    .join('');
}

/** The deployment's values, as the page's server wrote them. */
export function readDeployment(document: Pick<Document, 'querySelector'>): Deployment {
  const read = (key: keyof Deployment) =>
    document.querySelector<HTMLMetaElement>(`meta[name="${NAMES[key]}"]`)?.content || null;
  return { work: read('work'), account: read('account') };
}
