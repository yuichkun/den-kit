// What a release of the desktop app or a deployment of the browser editor says about the data
// den-kit may send: who receives it, as den-kit's question names them, the email address a
// person writes to about their data, the receiver's privacy policy, and where crash reports go.
// den-kit names none of them itself (docs/principles.md, principle 7). Without a receiver, a
// contact and a privacy policy den-kit asks nothing and sends nothing.

export interface DataSettings {
  receiver: string;
  contact: string;
  /** The address of the receiver's privacy policy: an https page. */
  policy: string;
  /** Where crash reports go: a Sentry DSN. Null to send none. */
  crashReports: string | null;
}

const line = (value: unknown, longest: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= longest && !/\p{Cc}/u.test(text) ? text : null;
};

/** A Sentry DSN, https://<public key>@<host>/<project>, or null. */
export function crashDsn(value: unknown): string | null {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  return url?.protocol === 'https:' && url.username && !url.password && /^\/\d+$/.test(url.pathname)
    ? url.href
    : null;
}

/** The address of an https page, or null. */
export function pageAddress(value: unknown): string | null {
  const url = URL.parse(line(value, 2000) ?? '');
  return url?.protocol === 'https:' && !url.username && !url.password ? url.href : null;
}

/**
 * The settings as they were given, or null when they name no receiver, no contact to write to or no
 * privacy policy.
 */
export function dataSettings(given: {
  receiver?: unknown;
  contact?: unknown;
  policy?: unknown;
  crashReports?: unknown;
}): DataSettings | null {
  const receiver = line(given.receiver, 80);
  const contact = line(given.contact, 254);
  const policy = pageAddress(given.policy);
  if (!receiver || !contact || !policy || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(contact))
    return null;
  return { receiver, contact, policy, crashReports: crashDsn(given.crashReports) };
}
