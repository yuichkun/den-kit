// The KeyNames interface (src/host) in the page: a Mac's names on macOS, iOS and iPadOS,
// and Windows' and Linux's elsewhere, from what the browser says it runs on. The desktop
// app, the development host and any host in a browser read it here, so den-kit's own code
// never asks which system it runs on.
import { macKeys, pcKeys, type KeyNames } from '../../src/host/keys.ts';

interface Platform {
  userAgentData?: { platform?: string };
  platform?: string;
  userAgent?: string;
}

export function browserKeys(platform: Platform = navigator as Platform): KeyNames {
  const name = platform.userAgentData?.platform || platform.platform || platform.userAgent || '';
  return /mac|iphone|ipad|ios/i.test(name) ? macKeys : pcKeys;
}
