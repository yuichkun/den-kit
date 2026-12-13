// The account service protocol shared by the desktop and web hosts.
import type { Account } from './src/host/index.ts';

/** A caller supplies only an API path. In particular it cannot select an origin or an auth route. */
export function accountUrl(api: string, path: string): URL {
  const url = new URL(path, api);
  if (
    !path.startsWith('/v1/') ||
    url.origin !== api ||
    !url.pathname.startsWith('/v1/') ||
    /\\|%2f|%5c|\p{Cc}/iu.test(path.split(/[?#]/, 1)[0]!)
  )
    throw Error('Invalid account path.');
  return url;
}

export async function accountState(response: Response): ReturnType<Account['state']> {
  if (response.status === 401) return { signedIn: false, features: [] };
  if (response.ok) {
    const { account } = await response.json();
    if (typeof account?.email === 'string' && account.email)
      return { signedIn: true, email: account.email, features: [] };
  }
  throw Error('Could not check the account.');
}
