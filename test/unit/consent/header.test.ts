// What a run says about den-kit and the device: only values a usage record may hold, and
// classes instead of what tells one device from another.
import { expect, it } from 'vite-plus/test';
import { areUsageValues } from '../../../src/host/usage.ts';
import {
  browserDevice,
  memoryClass,
  runFacts,
  usageValues,
  utcOffset,
  versionNumbers,
} from '../../../consent/header.ts';

it('leaves out every value a usage record may not hold', () => {
  const values = usageValues({
    version: '1.2.3',
    cores: 8,
    beta: true,
    text: 'two words',
    long: 'w'.repeat(49),
    half: 0.5,
    below: -1,
    missing: undefined,
    nothing: null,
    'Bad Key': 'word',
  });
  expect(values).toEqual({ version: '1.2.3', cores: 8, beta: true });
  const many = usageValues(Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`k${n}`, n])));
  expect(areUsageValues(many)).toBe(true);
});

it('writes the time zone as its distance from UTC', () => {
  expect(utcOffset(-480)).toBe('+08:00');
  expect(utcOffset(0)).toBe('+00:00');
  expect(utcOffset(210)).toBe('-03:30');
  expect(utcOffset(-345)).toBe('+05:45');
});

it('gives memory as a class', () => {
  expect([0.25, 1, 3.8, 7.6, 12, 16, 17.2, 31.9, 36, 64].map(memoryClass)).toEqual([
    1, 1, 4, 8, 16, 16, 16, 32, 32, 64,
  ]);
  expect(memoryClass(0)).toBeUndefined();
  expect(memoryClass(Number.NaN)).toBeUndefined();
});

it('keeps only the numbers of a system version', () => {
  expect(versionNumbers('15.2')).toBe('15.2');
  expect(versionNumbers('10.0.26100')).toBe('10.0.26100');
  expect(versionNumbers('6.8.0-49-generic')).toBe('6.8.0');
  expect(versionNumbers('6.1.0-someone-custom')).toBe('6.1.0');
  expect(versionNumbers('custom')).toBeUndefined();
});

it('puts together what a run says, and leaves out what the host cannot tell', () => {
  const page = { language: 'ja', timezoneOffset: -540, cores: 10 };
  expect(
    runFacts(
      'desktop',
      '1.2.3',
      { os: 'mac', os_version: '15.2', arch: 'arm64', memory_gb: 36 },
      page,
    ),
  ).toEqual({
    version: '1.2.3',
    host: 'desktop',
    os: 'mac',
    os_version: '15.2',
    arch: 'arm64',
    lang: 'ja',
    tz: '+09:00',
    cores: 10,
    memory_gb: 32,
  });
  expect(runFacts('web', undefined, { os: 'other' }, { ...page, cores: undefined })).toEqual({
    host: 'web',
    os: 'other',
    lang: 'ja',
    tz: '+09:00',
  });
});

it.each([
  [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    { os: 'mac', engine: 'chromium', engine_version: 143 },
  ],
  [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
    { os: 'windows', engine: 'gecko', engine_version: 146 },
  ],
  [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
    { os: 'mac', engine: 'webkit', engine_version: 26 },
  ],
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    { os: 'ios', engine: 'webkit', engine_version: 18 },
  ],
  [
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    { os: 'android', engine: 'chromium', engine_version: 143 },
  ],
  [
    'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    { os: 'chromeos', engine: 'chromium', engine_version: 143 },
  ],
  [
    'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
    { os: 'linux', engine: 'gecko', engine_version: 146 },
  ],
  ['Something/1.0', { os: 'other', engine: 'other' }],
])('reads the system and the engine of a browser (%s)', (userAgent, expected) => {
  expect(browserDevice({ userAgent })).toEqual({ ...expected, memory_gb: undefined });
});

it('prefers what a browser says of itself over its user-agent text', () => {
  expect(
    browserDevice({
      userAgent:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/100.0.0.0 Safari/537.36',
      userAgentData: {
        brands: [
          { brand: 'Not_A Brand', version: '8' },
          { brand: 'Chromium', version: '143' },
        ],
        platform: 'Windows',
      },
      deviceMemory: 8,
    }),
  ).toEqual({ os: 'windows', engine: 'chromium', engine_version: 143, memory_gb: 8 });
});
