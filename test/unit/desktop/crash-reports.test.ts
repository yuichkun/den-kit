// The desktop app's crash reports (desktop/crash-reports.ts), what can be checked without
// Electron: nothing sent while the person does not allow them, Sentry started once and only with
// their yes, with only the kept parts and every report scrubbed, and what an earlier launch left
// removed at a launch without it. test/desktop/crash-reports.test.ts checks the same in Electron.
import { describe, expect, it } from 'vite-plus/test';
import { DATA_COLLECTION, gate } from '../../../consent/crash-report.ts';
import { CONSENT_VERSION } from '../../../src/host/consent.ts';
import {
  CrashPermission,
  CrashReports,
  MAIN_INTEGRATIONS,
  mainOptions,
  type CrashReportsOptions,
  type SentryMain,
} from '../../../desktop/crash-reports.ts';

const DSN = 'https://0123456789abcdef@reports.test/4507';
const ENVIRONMENT = 'production';
const RELEASE = 'den-kit@1.2.3';
const HOME = '/Users/somebody';
const KEY = 'bp_live_0123456789abcdef';

type Transport = ReturnType<SentryMain['makeElectronTransport']>;
type Envelope = Parameters<Transport['send']>[0];

/** Sentry's main-process SDK as far as den-kit uses it, keeping what den-kit gives it. */
function fakeSentry() {
  const sent: Envelope[] = [];
  const inits: Array<ReturnType<typeof mainOptions>> = [];
  const base = () =>
    ({
      send: async (envelope: Envelope) => {
        sent.push(envelope);
        return { statusCode: 200 };
      },
      flush: async () => true,
    }) as Transport;
  const sentry = {
    init: (options: ReturnType<typeof mainOptions>) => {
      inits.push(options);
    },
    IPCMode: { Classic: 1, Protocol: 2, Both: 3 },
    makeElectronTransport: base,
    // The offline transport hands each envelope to the transport it wraps, as Sentry's does when it can send.
    makeElectronOfflineTransport: (make: typeof base) => make,
  } as unknown as SentryMain;
  return { sentry, sent, inits };
}

function setup(options: Partial<CrashReportsOptions> = {}) {
  const state = { allowed: false, cleared: 0, loads: 0 };
  const fake = fakeSentry();
  const reports = new CrashReports({
    dsn: DSN,
    environment: ENVIRONMENT,
    release: RELEASE,
    allowed: () => state.allowed,
    redactions: () => [
      [HOME, '~'],
      [KEY, '[key]'],
    ],
    sentry: async () => {
      state.loads++;
      return fake.sentry;
    },
    clear: () => {
      state.cleared++;
    },
    ...options,
  });
  return { reports, state, ...fake };
}

const report = () => ({
  event_id: 'e',
  server_name: 'Somebodys-MacBook-Pro',
  exception: {
    values: [{ type: 'Error', value: `Could not read ${HOME}/Music/Song.wav with ${KEY}` }],
  },
});

describe('desktop crash reports', () => {
  it('waits for the page to confirm an account yes that the device does not allow', async () => {
    const permission = new CrashPermission();
    const { reports, state, inits, sent } = setup({ allowed: permission.allowed });
    const device = { usage: false, crashes: false, version: CONSENT_VERSION };
    const record = JSON.stringify({
      device,
      account: { is: 'read', answer: { ...device, crashes: true }, updatedAt: 1 },
    });
    permission.kept(record);
    await reports.launch();
    expect(state).toMatchObject({ cleared: 1, loads: 0 });
    // Writing the record again while the account service is unavailable grants nothing.
    permission.page = false;
    permission.kept(record);
    await reports.follow();
    expect(inits).toEqual([]);

    // A successful check can confirm exactly the same record without another write.
    permission.page = true;
    await reports.follow();
    expect(inits).toHaveLength(1);
    const transport = inits[0]!.transport!(
      {} as Parameters<SentryMain['makeElectronTransport']>[0],
    );
    const envelope = [{}, []] as unknown as Envelope;
    await transport.send(envelope);
    expect(sent).toHaveLength(1);
    // A new page must confirm the account again, even with Sentry already loaded.
    permission.page = undefined;
    await transport.send(envelope);
    permission.page = true;
    permission.kept(JSON.stringify({ device }));
    await transport.send(envelope);
    expect(sent).toHaveLength(1);
  });

  it('allows early reports under a device yes unless a stored account no rules them out', () => {
    const permission = new CrashPermission();
    const device = { usage: false, crashes: true, version: CONSENT_VERSION };
    permission.kept(JSON.stringify({ device }));
    expect(permission.allowed()).toBe(true);
    permission.kept(
      JSON.stringify({
        device,
        account: { is: 'read', answer: { ...device, crashes: false }, updatedAt: 1 },
      }),
    );
    expect(permission.allowed()).toBe(false);
  });

  it('sends through the gate only while the person allows crash reports, and drops what it does not send', async () => {
    let allowed = true;
    const { sentry, sent } = fakeSentry();
    const transport = gate(
      sentry.makeElectronTransport,
      () => allowed,
    )({} as Parameters<SentryMain['makeElectronTransport']>[0]);
    const envelope = [{}, []] as unknown as Envelope;
    expect(await transport.send(envelope)).toEqual({ statusCode: 200 });
    allowed = false;
    expect(await transport.send(envelope)).toEqual({});
    expect(sent).toEqual([envelope]);
    expect(await transport.flush(10)).toBe(true);
  });

  it('starts Sentry with only the kept parts, nothing collected beyond the error, and every report scrubbed', () => {
    let allowed = true;
    const { sentry } = fakeSentry();
    const options = mainOptions(sentry, {
      dsn: DSN,
      environment: ENVIRONMENT,
      release: RELEASE,
      allowed: () => allowed,
      redactions: () => [[HOME, '~']],
    });
    expect(options.dsn).toBe(DSN);
    // The release's environment tells its reports apart from other builds' in the same project.
    expect(options.environment).toBe(ENVIRONMENT);
    expect(options.release).toBe(RELEASE);
    expect(options.ipcMode).toBe(sentry.IPCMode.Classic);
    expect(options.getSessions!()).toEqual([]);
    const defaults = [...MAIN_INTEGRATIONS, 'ElectronBreadcrumbs', 'ElectronNet', 'Screenshots']
      .concat('PreloadInjection', 'AdditionalContext', 'RendererEventLoopBlock', 'ContextLines')
      .concat('LocalVariables', 'MainProcessSession', 'Console', 'NodeFetch', 'FunctionToString')
      .map(name => ({ name }));
    const integrations = options.integrations as (d: typeof defaults) => typeof defaults;
    expect(new Set(integrations(defaults).map(i => i.name))).toEqual(MAIN_INTEGRATIONS);
    expect(options.dataCollection).toBe(DATA_COLLECTION);
    expect(options).toMatchObject({
      includeServerName: false,
      sendClientReports: false,
      traceLifecycle: 'static',
    });
    expect(options.beforeBreadcrumb!({ message: 'Clicked Export' })).toBeNull();
    const beforeSend = options.beforeSend as (event: ReturnType<typeof report>) => unknown;
    expect(beforeSend(report())).toEqual({
      event_id: 'e',
      exception: {
        values: [{ type: 'Error', value: `Could not read ~/Music/Song.wav with ${KEY}` }],
      },
    });
    allowed = false;
    expect(beforeSend(report())).toBeNull();
  });

  it('at a launch without a yes, loads no Sentry and removes what an earlier launch left', async () => {
    const { reports, state, inits } = setup();
    await reports.launch();
    expect(state).toMatchObject({ cleared: 1, loads: 0 });
    expect(inits).toEqual([]);
  });

  it('at a launch with a yes, starts Sentry once and removes nothing', async () => {
    const { reports, state, inits } = setup();
    state.allowed = true;
    await reports.launch();
    await reports.follow();
    expect(state).toMatchObject({ cleared: 0, loads: 1 });
    expect(inits).toHaveLength(1);
    expect(inits[0]!.dsn).toBe(DSN);
  });

  it('starts Sentry when the person allows crash reports later, and only then', async () => {
    const { reports, state, inits } = setup();
    await reports.launch();
    await reports.follow();
    expect(inits).toEqual([]);
    state.allowed = true;
    await reports.follow();
    state.allowed = false;
    await reports.follow();
    state.allowed = true;
    await reports.follow();
    expect(inits).toHaveLength(1);
  });

  it('never stops den-kit: Sentry that cannot load or start, or a folder that cannot be removed, changes nothing', async () => {
    const failing = setup({
      sentry: () => Promise.reject(new Error('no Sentry')),
      clear: () => {
        throw new Error('busy');
      },
    });
    await expect(failing.reports.launch()).resolves.toBeUndefined();
    failing.state.allowed = true;
    await expect(failing.reports.follow()).resolves.toBeUndefined();
    const throwing = setup();
    throwing.sentry.init = () => {
      throw new Error('cannot start');
    };
    throwing.state.allowed = true;
    await expect(throwing.reports.launch()).resolves.toBeUndefined();
  });
});
