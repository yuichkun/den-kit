// A synthetic identity provider, an ephemeral verification key and a loopback callback.
// No account, external browser, provider session or network endpoint is used.
import { expect, it } from 'vite-plus/test';
import { generateKeyPair, SignJWT } from 'jose';
import {
  PlanAccounts,
  newRegistrations,
  type PlanRegistrations,
} from '../../../desktop/plan-auth.ts';

it('authorizes as the app, reuses a verified registration and revokes the saved renewable session', async () => {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  let persisted: PlanRegistrations = newRegistrations();
  const host = persisted.host;
  const grants: URLSearchParams[] = [],
    browsers: URL[] = [];
  let confirmation = 0;
  let registration = 'fixture-registration';
  let cancelOnSave: AbortController | undefined;
  const service = new PlanAccounts({
    read: async () => structuredClone(persisted),
    save: async state => {
      persisted = structuredClone(state);
      cancelOnSave?.abort();
    },
    choose: async profiles =>
      profiles.find(profile => profile.client === registration)?.client ?? 'new',
    welcome: async () => {
      confirmation++;
    },
    verifyKey: async () => publicKey,
    browser: async address => {
      const url = new URL(address);
      browsers.push(url);
      const redirect = new URL(url.searchParams.get('redirect_uri')!);
      expect(redirect.hostname).toBe('127.0.0.1');
      redirect.search = new URLSearchParams({
        state: url.searchParams.get('state')!,
        code: 'fixture-code',
        client_id: registration,
      }).toString();
      await fetch(redirect);
    },
    request: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('openid-configuration'))
        return Response.json({
          issuer: 'https://auth.openai.com',
          revocation_endpoint: 'https://auth.openai.com/fixture-revoke',
        });
      const form = init!.body as URLSearchParams;
      grants.push(form);
      if (path.endsWith('fixture-revoke')) return new Response(null, { status: 200 });
      const jwt = await new SignJWT({ nonce: browsers.at(-1)!.searchParams.get('nonce') })
        .setProtectedHeader({ alg: 'RS256' })
        .setIssuer('https://auth.openai.com')
        .setAudience(registration)
        .setSubject('musician-' + registration)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);
      return Response.json({
        access_token: registration === 'fixture-registration' ? 'fixture-access' : 'second-access',
        refresh_token: 'fixture-refresh',
        id_token: jwt,
        token_type: 'Bearer',
        expires_in: 90,
        scope: 'chatgpt.tokens.use.direct',
      });
    },
  });
  const check = async (value: string) => {
    expect(value).toBe('fixture-access');
    return 'Studio';
  };
  const account = (await service.connect(new AbortController().signal, check))!;
  expect(account.verified).toBe('Studio');
  const initial = browsers[0].searchParams;
  expect(initial.get('client_id')).toBe('dynamic_agent_client');
  expect(initial.get('agent_name_hint')).toBe('den-kit');
  expect(initial.get('ext_agent_host_id')).toBe(host);
  expect(initial.get('code_challenge_method')).toBe('S256');
  expect(grants[0].get('client_id')).toBe('fixture-registration');
  const oldHint = persisted.profiles[0].tokens!.idToken;
  expect((await service.connect(new AbortController().signal, check))?.owner).toBe(account.owner);
  const again = browsers[1].searchParams;
  expect(again.get('client_id')).toBe('fixture-registration');
  expect(again.has('agent_name_hint')).toBe(false);
  expect(again.get('id_token_hint')).toBe(oldHint);
  expect(again.get('state')).not.toBe(initial.get('state'));
  expect(persisted.profiles).toHaveLength(1);
  expect(confirmation).toBe(1);
  registration = 'second-registration';
  cancelOnSave = new AbortController();
  expect(await service.connect(cancelOnSave.signal, async () => 'Studio')).toBeNull();
  expect(confirmation).toBe(1);
  expect(await service.access(account)).toBe('fixture-access');
  cancelOnSave = undefined;
  const second = (await service.connect(new AbortController().signal, async () => 'Studio'))!;
  expect(second.owner).not.toBe(account.owner);
  expect(await service.access(account)).toBe('fixture-access');
  expect(await service.access(second)).toBe('second-access');
  await expect(service.access({ ...account, owner: second.owner })).rejects.toMatchObject({
    code: 'auth',
  });
  registration = 'fixture-registration';
  persisted.profiles[0].tokens!.expires = 0;
  expect(await service.access(account)).toBe('fixture-access');
  expect(grants.at(-1)!.get('grant_type')).toBe('refresh_token');
  await service.remove(account);
  expect(grants.at(-1)!.get('token_type_hint')).toBe('refresh_token');
  expect(persisted.active).toBeNull();
  expect(persisted.profiles[0].tokens).toBeUndefined();
  expect(await service.access(second)).toBe('second-access');
  expect(persisted.host).toBe(host);
});
