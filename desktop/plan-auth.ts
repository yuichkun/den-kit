// OpenAI's public, local open-source app flow. Only the host owns account
// registrations. The utility process receives a short-lived inference token.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const requiredScope = 'chatgpt.tokens.use.direct';
const scope = 'openid profile email offline_access resource.invoke ' + requiredScope;
const random = () => randomBytes(32).toString('base64url');
type Issued = { access: string; refresh: string; idToken: string; expires: number };
export interface Profile {
  client: string;
  subject: string;
  label: string;
  owner?: string;
  tokens?: Issued;
}
export interface PlanRegistrations {
  host: string;
  active: string | null;
  profiles: Profile[];
}
export const newRegistrations = (): PlanRegistrations => ({
  host: 'urn:uuid:' + randomUUID(),
  active: null,
  profiles: [],
});
// Only the connection record chooses the profile to use. Saving an authorization
// does not switch accounts. Older records have a label and a vault selection.
export interface AccountChoice {
  accountLabel?: string;
  owner?: string;
}
function selectedProfile(state: PlanRegistrations, choice: AccountChoice) {
  const matches = state.profiles.filter(
    p =>
      p.label === choice.accountLabel &&
      (choice.owner ? p.owner === choice.owner : p.client === state.active),
  );
  if (matches.length !== 1)
    throw Object.assign(Error('Choose your account again in Settings.'), { code: 'auth' });
  return matches[0]!;
}
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'), {
  timeoutDuration: 10000,
});
interface Services {
  read: () => Promise<PlanRegistrations>;
  save: (state: PlanRegistrations) => Promise<void>;
  choose: (profiles: Profile[]) => Promise<string | 'new' | null>;
  browser: (url: string) => Promise<void>;
  welcome: () => Promise<void>;
  request?: typeof fetch;
  verifyKey?: JWTVerifyGetKey;
}
async function callback(
  build: (redirect: string) => string,
  open: Services['browser'],
  state: string,
  signal: AbortSignal,
) {
  type Grant = { code: string; client: string | null };
  let resolveGrant!: (value: Grant) => void;
  let rejectGrant!: (error: Error) => void;
  const grant = new Promise<Grant>((resolve, reject) => {
    resolveGrant = resolve;
    rejectGrant = reject;
  });
  const server = createServer((req, res) => {
    const u = URL.parse(req.url ?? '/', 'http://127.0.0.1');
    const headers = {
      'cache-control': 'no-store',
      'content-type': 'text/plain',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'",
    };
    if (
      !u ||
      req.method !== 'GET' ||
      req.headers.host !== new URL(redirect).host ||
      u.pathname !== '/auth/callback' ||
      u.searchParams.get('state') !== state
    ) {
      res.writeHead(400, headers).end('This sign-in attempt could not be recognized.');
      return;
    }
    const code = u.searchParams.get('code');
    if (!code || u.searchParams.has('error')) {
      res.writeHead(200, headers).end('Sign-in ended. Return to den-kit.');
      rejectGrant(Error('Authorization was declined.'));
      return;
    }
    res.writeHead(200, headers).end('Return to den-kit to continue.');
    resolveGrant({ code, client: u.searchParams.get('client_id') });
  });
  let redirect = '';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  try {
    if (!address || typeof address === 'string') throw Error('The callback could not start.');
    redirect = 'http://127.0.0.1:' + address.port + '/auth/callback';
    const abort = () => rejectGrant(Error('Authorization ended.'));
    const cancel = AbortSignal.any([signal, AbortSignal.timeout(3 * 60 * 1000)]);
    cancel.throwIfAborted();
    cancel.addEventListener('abort', abort, { once: true });
    try {
      const [result] = await Promise.all([grant, open(build(redirect))]);
      return { ...result, redirect };
    } finally {
      cancel.removeEventListener('abort', abort);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

export class PlanAccounts {
  private readonly service: Services;
  private updating: Promise<unknown> = Promise.resolve();
  constructor(service: Services) {
    this.service = service;
  }
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.updating.then(work);
    this.updating = result.catch(() => {});
    return result;
  }
  private async exchange(fields: Record<string, string>, signal?: AbortSignal) {
    const response = await (this.service.request ?? fetch)(issuer + '/api/accounts/oauth/token', {
      method: 'POST',
      redirect: 'error',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
      body: new URLSearchParams({ ...fields, resource }),
    });
    if (!response.ok) {
      if ([400, 401, 403].includes(response.status))
        throw Object.assign(Error('Sign-in needs to be renewed.'), { code: 'auth' });
      throw Object.assign(Error('The sign-in service is unavailable.'), { code: 'connection' });
    }
    const x = await response.json();
    if (
      typeof x.access_token !== 'string' ||
      !x.access_token ||
      typeof x.refresh_token !== 'string' ||
      !x.refresh_token ||
      typeof x.expires_in !== 'number' ||
      !Number.isFinite(x.expires_in) ||
      x.expires_in <= 0 ||
      typeof x.token_type !== 'string' ||
      x.token_type.toLowerCase() !== 'bearer'
    )
      throw Object.assign(Error('Incomplete token response.'), { code: 'auth' });
    if (
      (fields.grant_type === 'authorization_code' || x.scope !== undefined) &&
      (typeof x.scope !== 'string' || !x.scope.split(' ').includes(requiredScope))
    )
      throw Object.assign(Error('Plan use was not authorized.'), { code: 'auth' });
    return {
      access: x.access_token as string,
      refresh: x.refresh_token as string,
      expires: Date.now() + 1000 * x.expires_in,
      idToken: typeof x.id_token === 'string' ? x.id_token : '',
    };
  }

  connect<T>(signal: AbortSignal, verify: (token: string) => Promise<T>) {
    return this.serialize(async () => {
      const registrations = await this.service.read();
      const selected = await this.service.choose(registrations.profiles);
      if (!selected || signal.aborted) return null;
      const profile =
        selected === 'new' ? undefined : registrations.profiles.find(p => p.client === selected);
      if (selected !== 'new' && !profile) throw Error('Unknown registration.');
      const state = random(),
        nonce = random(),
        verifier = random();
      const { code, client, redirect } = await callback(
        uri => {
          const url = new URL(issuer + '/api/accounts/authorize');
          url.search = new URLSearchParams({
            client_id: profile?.client ?? 'dynamic_agent_client',
            ext_agent_host_id: registrations.host,
            ...(profile
              ? profile.tokens
                ? { id_token_hint: profile.tokens.idToken }
                : {}
              : { agent_name_hint: 'den-kit' }),
            redirect_uri: uri,
            response_type: 'code',
            scope,
            resource,
            state,
            nonce,
            code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          }).toString();
          return url.toString();
        },
        this.service.browser,
        state,
        signal,
      );
      const issued = client ?? profile?.client;
      if (!issued || issued === 'dynamic_agent_client' || (profile && issued !== profile.client))
        throw Error('Registration did not match.');
      const tokens = await this.exchange(
        {
          grant_type: 'authorization_code',
          client_id: issued,
          code,
          code_verifier: verifier,
          redirect_uri: redirect,
        },
        signal,
      );
      const { payload } = await jwtVerify(tokens.idToken, this.service.verifyKey ?? jwks, {
        issuer,
        audience: issued,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'sub', 'nonce', 'iat'],
      });
      const previous = registrations.profiles.find(p => p.client === issued);
      if (
        !payload.sub ||
        payload.nonce !== nonce ||
        (previous && previous.subject !== payload.sub) ||
        (payload.azp !== undefined && payload.azp !== issued)
      )
        throw Error('Account identity did not match.');
      const next: Profile = {
        client: issued,
        subject: payload.sub,
        label: previous?.label ?? 'Account ' + (registrations.profiles.length + 1),
        owner: previous?.owner ?? randomUUID(),
        tokens,
      };
      const verified = await verify(tokens.access);
      signal.throwIfAborted();
      await this.service.save({
        ...registrations,
        profiles: [...registrations.profiles.filter(p => p.client !== issued), next],
      });
      if (signal.aborted) return null;
      if (!previous) await this.service.welcome();
      return { verified, accountLabel: next.label, owner: next.owner };
    });
  }
  access(choice: AccountChoice) {
    return this.serialize(async () => {
      const state = await this.service.read(),
        p = selectedProfile(state, choice);
      if (!p.tokens?.access || !p.tokens.refresh)
        throw Object.assign(Error('Sign in to continue.'), { code: 'auth' });
      if (p.tokens.expires > Date.now() + 60000) return p.tokens.access;
      const renewed = await this.exchange({
        grant_type: 'refresh_token',
        client_id: p.client,
        refresh_token: p.tokens.refresh,
      });
      // Retain the identity token already verified at authorization for the next hint.
      p.tokens = { ...renewed, idToken: p.tokens.idToken };
      await this.service.save(state);
      return renewed.access;
    });
  }
  remove(choice: AccountChoice) {
    return this.serialize(async () => {
      const state = await this.service.read(),
        p = selectedProfile(state, choice);
      if (!p.tokens) return;
      const request = this.service.request ?? fetch;
      const get = await request(issuer + '/.well-known/openid-configuration', {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (!get.ok) throw Error('Could not read sign-out configuration.');
      const config = await get.json();
      const endpoint = new URL(config.revocation_endpoint);
      if (
        config.issuer !== issuer ||
        endpoint.origin !== issuer ||
        endpoint.username ||
        endpoint.password
      )
        throw Error('Invalid sign-out configuration.');
      const result = await request(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({
          client_id: p.client,
          token: p.tokens.refresh,
          token_type_hint: 'refresh_token',
        }),
      });
      if (result.status !== 200)
        throw Error('Could not confirm sign-out. Try removing the connection again.');
      delete p.tokens;
      if (state.active === p.client) state.active = null;
      await this.service.save(state);
    });
  }
}
