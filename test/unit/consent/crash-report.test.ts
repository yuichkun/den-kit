// What a crash report holds in every host (consent/crash-report.ts): nothing collected beyond the
// error, only the parts of Sentry that take errors nobody caught, and each report without what
// reading it does not need, without the texts a host names, and with long messages cut.
import { describe, expect, it } from 'vite-plus/test';
import {
  DATA_COLLECTION,
  MESSAGE_LIMIT,
  PAGE_INTEGRATIONS,
  crashRelease,
  scrub,
} from '../../../consent/crash-report.ts';

const HOME = '/Users/somebody';
const KEY = 'bp_live_0123456789abcdef';
const DEBUG_ID = '0b9a44f0-5e5b-4b5b-9c3a-0e3f7a1d2c4b';

const report = () =>
  ({
    event_id: 'e',
    server_name: 'Somebodys-MacBook-Pro',
    user: { ip_address: '{{auto}}', id: 'someone' },
    request: { url: 'http://127.0.0.1:5247/?work=Song', headers: { 'User-Agent': 'x' } },
    breadcrumbs: [{ message: 'Clicked Export' }],
    extra: { arguments: ['Song'] },
    contexts: {
      culture: { locale: 'ja-JP', timezone: 'Asia/Tokyo' },
      device: { boot_time: '2026-11-01T00:00:00.000Z', memory_size: 17179869184, arch: 'arm64' },
      os: { name: 'macOS', version: '26.2' },
    },
    exception: {
      values: [
        {
          type: 'Error',
          value: `Could not read ${HOME}/Music/Song.wav with ${KEY}`,
          stacktrace: { frames: [{ filename: `${HOME}/den-kit/main.cjs`, function: 'read' }] },
        },
      ],
    },
    // The ID its build gave the file an error came from, under the name the stack gives the file.
    debug_meta: {
      images: [{ type: 'sourcemap', code_file: `${HOME}/den-kit/main.cjs`, debug_id: DEBUG_ID }],
    },
    tags: { 'event.process': 'browser' },
  }) as Parameters<typeof scrub>[0];

describe('a crash report', () => {
  it('names den-kit and its version as the release', () => {
    expect(crashRelease('1.2.3')).toBe('den-kit@1.2.3');
  });

  it('collects nothing beyond the error', () => {
    expect(DATA_COLLECTION).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      frameContextLines: 0,
    });
  });

  it('keeps of the page’s parts of Sentry only those that take errors nobody caught', () => {
    expect(PAGE_INTEGRATIONS).toEqual(
      new Set(['EventFilters', 'GlobalHandlers', 'LinkedErrors', 'Dedupe']),
    );
  });

  it('keeps only what it takes to read it, without the home folder or the keys', () => {
    const scrubbed = scrub(report(), [
      [HOME, '~'],
      [KEY, '[key]'],
    ]);
    for (const field of ['server_name', 'user', 'request', 'breadcrumbs', 'extra'] as const)
      expect(scrubbed[field], field).toBeUndefined();
    expect(scrubbed.contexts).toEqual({
      device: { memory_size: 17179869184, arch: 'arm64' },
      os: { name: 'macOS', version: '26.2' },
    });
    expect(scrubbed.exception!.values![0]).toEqual({
      type: 'Error',
      value: 'Could not read ~/Music/Song.wav with [key]',
      stacktrace: { frames: [{ filename: '~/den-kit/main.cjs', function: 'read' }] },
    });
    // Sentry finds a file's source map by this ID, and the ID by the file's name in the stack.
    expect(scrubbed.debug_meta).toEqual({
      images: [{ type: 'sourcemap', code_file: '~/den-kit/main.cjs', debug_id: DEBUG_ID }],
    });
    expect(scrubbed.tags).toEqual({ 'event.process': 'browser' });
  });

  it('leaves a text of a few characters, such as the root folder, as it is', () => {
    const scrubbed = scrub(report(), [
      ['/', '~'],
      ['', '[key]'],
      ['abc', '[key]'],
    ]);
    expect(scrubbed.exception!.values![0]!.value).toBe(
      `Could not read ${HOME}/Music/Song.wav with ${KEY}`,
    );
  });

  it('cuts a long message, which may quote what the person made, after the texts are taken out', () => {
    const long = report();
    const quoted = 'x'.repeat(MESSAGE_LIMIT);
    long.message = `${HOME}/a.wav ${quoted}`;
    long.exception!.values![0]!.value = `${KEY} ${quoted}`;
    const scrubbed = scrub(long, [
      [HOME, '~'],
      [KEY, '[key]'],
    ]);
    expect(scrubbed.message).toBe(`~/a.wav ${quoted}`.slice(0, MESSAGE_LIMIT) + '…');
    expect(scrubbed.exception!.values![0]!.value).toBe(
      `[key] ${quoted}`.slice(0, MESSAGE_LIMIT) + '…',
    );
    const short = report();
    short.message = quoted;
    expect(scrub(short, []).message).toBe(quoted);
  });

  it('is scrubbed whatever it lacks', () => {
    expect(scrub({ event_id: 'e' }, [[HOME, '~']])).toEqual({ event_id: 'e' });
  });
});
