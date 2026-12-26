// The browser editor's crash reports (web/crash-reports.ts): nothing of Sentry loads before the
// person allows them, it starts once, under the deployment's environment, with only the kept parts
// and every report scrubbed, and nothing is sent once they are turned off, in this window or in
// another.
import { describe, expect, it } from 'vite-plus/test';
import { CONSENT_KEY, allowsCrashes, readKept } from '../../consent/answers.ts';
import { DATA_COLLECTION, PAGE_INTEGRATIONS } from '../../consent/crash-report.ts';
import { pageConsent, WAIT } from '../../consent/page.ts';
import { CONSENT_VERSION, type Consent } from '../../src/host/consent.ts';
import {
  pageOptions,
  webCrashReports,
  type SentryBrowser,
  type WebCrashReportsOptions,
} from '../../web/crash-reports.ts';
import { clock, memory, service, settle } from './consent/fakes.ts';

const DSN = 'https://0123456789abcdef@reports.test/4507';
const KEY = 'bridge-token-0123456789';

type Options = ReturnType<typeof pageOptions>;
type Transport = ReturnType<SentryBrowser['makeFetchTransport']>;
type Envelope = Parameters<Transport['send']>[0];

/** Sentry's browser SDK as far as den-kit uses it, keeping what den-kit gives it. */
function fakeSentry() {
  const sent: Envelope[] = [];
  const inits: Options[] = [];
  const sentry = {
    init: (options: Options) => {
      inits.push(options);
      return undefined;
    },
    makeFetchTransport: () =>
      ({
        send: async (envelope: Envelope) => {
          sent.push(envelope);
          return { statusCode: 200 };
        },
        flush: async () => true,
      }) as Transport,
  } as unknown as SentryBrowser;
  return { sentry, sent, inits };
}

function setup(options: Partial<WebCrashReportsOptions> = {}) {
  const fake = fakeSentry();
  const state = { loads: 0 };
  const set = webCrashReports({
    dsn: DSN,
    environment: 'staging',
    version: '1.2.3',
    redactions: () => [[KEY, '[key]']],
    sentry: async () => {
      state.loads++;
      return fake.sentry;
    },
    kept: async () => true,
    ...options,
  });
  return { set, state, ...fake };
}

const report = () => ({
  event_id: 'e',
  request: { url: 'https://page.test/?share=abc', headers: { 'User-Agent': 'x' } },
  exception: { values: [{ type: 'Error', value: `Could not connect with ${KEY}` }] },
});
const settled = () => new Promise(resolve => setTimeout(resolve));
/** What Sentry does with a report before it sends it: the report as it goes, or null when it does not. */
const beforeSend = (options: Options) =>
  options.beforeSend as unknown as (event: unknown) => Promise<unknown>;

describe('the browser editor’s crash reports', () => {
  it('wait for confirmation of a cached account yes when the browser itself says no', async () => {
    const time = clock();
    const api = service();
    const answer = { usage: false, crashes: true, version: CONSENT_VERSION };
    const { storage } = memory({
      [CONSENT_KEY]: JSON.stringify({
        device: { ...answer, crashes: false },
        account: { is: 'read', answer, updatedAt: 1 },
        accountScope: api.state.scope,
      }),
    });
    const { set, state, inits } = setup({
      kept: async () => allowsCrashes(readKept(await storage.read(CONSENT_KEY))),
    });
    let reply!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => (reply = resolve));
    api.state.signedIn = true;
    api.state.consent = answer;
    api.state.answer = () => pending;
    const page = pageConsent({
      storage,
      account: api.account,
      receiver: 'Example Inc.',
      contact: 'data@example.test',
      policy: 'https://example.test/privacy',
      list: 'https://example.test/usage-data',
      scope: 'browser',
      crashes: set,
      header: () => ({ version: '1.2.3', host: 'web' }),
      now: time.now,
      later: time.later,
    });
    const reading = (page.consent as Consent).state();
    await settle();
    expect(api.to('/v1/consent', 'GET')).toHaveLength(1);
    expect(state.loads).toBe(0);
    reply(api.json(503, {}));
    await settle();
    expect(state.loads).toBe(0);
    api.state.answer = null;
    await time.advance(WAIT.retryMs);
    await reading;
    expect(inits).toHaveLength(1);
    expect(await beforeSend(inits[0]!)(report())).not.toBeNull();
  });

  it('load nothing of Sentry until the person allows them', async () => {
    const { set, state, inits } = setup();
    set(false);
    await settled();
    expect(state.loads).toBe(0);
    expect(inits).toEqual([]);
  });

  it('start Sentry once, the first time they are allowed', async () => {
    const { set, state, inits } = setup();
    set(true);
    set(false);
    set(true);
    await settled();
    expect(state.loads).toBe(1);
    expect(inits).toHaveLength(1);
    // The deployment's environment tells its reports apart from other deployments' in the same project.
    expect(inits[0]).toMatchObject({
      dsn: DSN,
      environment: 'staging',
      release: 'den-kit@1.2.3',
    });
  });

  it('start with only the kept parts, nothing collected beyond the error, and every report scrubbed', async () => {
    let allowed = true;
    const { sentry } = fakeSentry();
    const options = pageOptions(sentry, {
      dsn: DSN,
      environment: 'staging',
      version: undefined,
      redactions: () => [[KEY, '[key]']],
      allowed: () => allowed,
      kept: async () => true,
    });
    expect(options.release).toBeUndefined();
    const defaults = [...PAGE_INTEGRATIONS, 'FunctionToString', 'ConversationId']
      .concat('BrowserApiErrors', 'Breadcrumbs', 'Console', 'HttpContext', 'CultureContext')
      .concat('BrowserSession')
      .map(name => ({ name }));
    const integrations = options.integrations as (d: typeof defaults) => typeof defaults;
    expect(new Set(integrations(defaults).map(i => i.name))).toEqual(PAGE_INTEGRATIONS);
    expect(options.dataCollection).toBe(DATA_COLLECTION);
    expect(options.sendClientReports).toBe(false);
    expect(options.beforeBreadcrumb!({ message: 'Clicked Export' })).toBeNull();
    expect(await beforeSend(options)(report())).toEqual({
      event_id: 'e',
      exception: { values: [{ type: 'Error', value: 'Could not connect with [key]' }] },
    });
    allowed = false;
    expect(await beforeSend(options)(report())).toBeNull();
  });

  it('send nothing once they are turned off, and send again when they are turned back on', async () => {
    const { set, inits, sent } = setup();
    set(true);
    await settled();
    const transport = inits[0]!.transport!(
      {} as Parameters<SentryBrowser['makeFetchTransport']>[0],
    );
    const envelope = [{}, []] as unknown as Envelope;
    await transport.send(envelope);
    set(false);
    expect(await transport.send(envelope)).toEqual({});
    expect(await beforeSend(inits[0]!)(report())).toBeNull();
    expect(sent).toHaveLength(1);
    set(true);
    await transport.send(envelope);
    expect(sent).toHaveLength(2);
  });

  it('send no report once the kept answer turns to no, in a window that is not told of it', async () => {
    let kept = true;
    const { set, inits } = setup({ kept: async () => kept });
    set(true);
    await settled();
    expect(await beforeSend(inits[0]!)(report())).not.toBeNull();
    // The person turns crash reports off in the window den-kit runs in. This one was refused its
    // work, and nobody tells it.
    kept = false;
    expect(await beforeSend(inits[0]!)(report())).toBeNull();
    kept = true;
    expect(await beforeSend(inits[0]!)(report())).not.toBeNull();
  });

  it('send no report while the kept answer cannot be read', async () => {
    const { set, inits } = setup({ kept: () => Promise.reject(new Error('no storage')) });
    set(true);
    await settled();
    expect(await beforeSend(inits[0]!)(report())).toBeNull();
  });

  it('never stop den-kit: Sentry that cannot load or start changes nothing', async () => {
    const failing = setup({ sentry: () => Promise.reject(new Error('no Sentry')) });
    failing.set(true);
    const throwing = setup();
    throwing.sentry.init = () => {
      throw new Error('cannot start');
    };
    throwing.set(true);
    await settled();
    expect(throwing.inits).toEqual([]);
  });
});
