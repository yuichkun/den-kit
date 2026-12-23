// What a run of usage records says about den-kit and the device it runs on
// (docs/usage-data.md, "What each run says"): put together from what the page can read and
// what its host tells it. Sizes are classes and versions are numbers, so that no value tells
// one device from the others like it.
import type { DeviceFacts } from '../src/host/index.ts';
import { USAGE_FORMAT, type UsageValue } from '../src/host/usage.ts';

/** What the page reads about the device and the person's settings. */
export interface PageFacts {
  language: string;
  /** Minutes behind UTC, as Date#getTimezoneOffset gives them. */
  timezoneOffset: number;
  cores: number | undefined;
}

const thisPage = (): PageFacts => ({
  language: navigator.language,
  timezoneOffset: new Date().getTimezoneOffset(),
  cores: navigator.hardwareConcurrency,
});

/** The values of `values` that a usage record may hold: the rest are left out. */
export function usageValues(values: Readonly<Record<string, unknown>>): Record<string, UsageValue> {
  const kept: Record<string, UsageValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (Object.keys(kept).length >= USAGE_FORMAT.values) break;
    if (!USAGE_FORMAT.key.test(key)) continue;
    if (
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) ||
      (typeof value === 'string' && USAGE_FORMAT.word.test(value))
    )
      kept[key] = value;
  }
  return kept;
}

/** The time zone as its distance from UTC, such as +08:00 or -03:30. */
export function utcOffset(minutesBehind: number): string {
  const minutes = Math.round(Math.abs(minutesBehind));
  const two = (n: number) => String(n).padStart(2, '0');
  // Date#getTimezoneOffset counts the minutes UTC is ahead: a zone east of UTC gives a negative number.
  return `${minutesBehind > 0 ? '-' : '+'}${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
}

/** A memory size as its class: the nearest power of two in GB, and 1 for anything smaller. */
export function memoryClass(gb: number): number | undefined {
  if (!(gb > 0) || !Number.isFinite(gb)) return undefined;
  return Math.max(1, 2 ** Math.round(Math.log2(gb)));
}

/** A system's version as numbers with dots: what follows them, such as a build's own name, is left out. */
export function versionNumbers(version: string): string | undefined {
  return /^\d+(\.\d+){0,2}/.exec(version)?.[0];
}

/** The device's facts as den-kit sends them: the system's version as numbers, and the memory as its class. */
export function sentDevice(device: DeviceFacts): DeviceFacts {
  return {
    ...device,
    os_version: device.os_version && versionNumbers(device.os_version),
    memory_gb: device.memory_gb === undefined ? undefined : memoryClass(device.memory_gb),
  };
}

/** What a run says about den-kit and the device. */
export function runFacts(
  host: string,
  version: string | undefined,
  device: DeviceFacts,
  page: PageFacts = thisPage(),
): Record<string, UsageValue> {
  const sent = sentDevice(device);
  return usageValues({
    version,
    host,
    os: sent.os,
    os_version: sent.os_version,
    arch: sent.arch,
    engine: sent.engine,
    engine_version: sent.engine_version,
    lang: page.language,
    tz: utcOffset(page.timezoneOffset),
    cores: page.cores,
    memory_gb: sent.memory_gb,
  });
}

interface BrowserNavigator {
  userAgent: string;
  /** Chromium: what the browser says of itself without the user-agent text. */
  userAgentData?: { brands?: { brand: string; version: string }[]; platform?: string };
  /** Chromium: the memory in GB, as a class of at most 8. */
  deviceMemory?: number;
}

const major = (version: string | undefined): number | undefined => {
  const number = Number.parseInt(version ?? '', 10);
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

/**
 * What a browser tells about the device: its system and its engine. A browser gives no version of the system
 * that is true, and no kind of processor, without being asked for what tells devices apart, so both are left
 * out.
 */
export function browserDevice(nav: BrowserNavigator = navigator): DeviceFacts {
  const ua = nav.userAgent;
  const chromium =
    nav.userAgentData?.brands?.find(each => each.brand === 'Chromium')?.version ??
    /\b(?:Chrome|Chromium)\/(\d+)/.exec(ua)?.[1];
  const gecko = /\bFirefox\/(\d+)/.exec(ua)?.[1];
  const engine =
    chromium !== undefined
      ? { engine: 'chromium', engine_version: major(chromium) }
      : gecko !== undefined
        ? { engine: 'gecko', engine_version: major(gecko) }
        : /\bAppleWebKit\//.test(ua)
          ? { engine: 'webkit', engine_version: major(/\bVersion\/(\d+)/.exec(ua)?.[1]) }
          : { engine: 'other' };
  const platform = nav.userAgentData?.platform || ua;
  const os = /Android/i.test(platform)
    ? 'android'
    : /iPhone|iPad|iPod|\biOS\b/i.test(platform)
      ? 'ios'
      : /CrOS|Chrom(e|ium) ?OS/i.test(platform)
        ? 'chromeos'
        : /Windows/i.test(platform)
          ? 'windows'
          : /Mac/i.test(platform)
            ? 'mac'
            : /Linux|X11/i.test(platform)
              ? 'linux'
              : 'other';
  return { os, ...engine, memory_gb: nav.deviceMemory };
}
