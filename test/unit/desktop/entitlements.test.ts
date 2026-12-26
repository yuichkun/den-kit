import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vite-plus/test';
import { checkMacEntitlements } from '../../../scripts/check-desktop-artifacts.ts';

const require = createRequire(import.meta.url);
const { mac } = require('js-yaml').load(readFileSync('electron-builder.yml', 'utf8'));
const plist = require('plist');
const camera = 'com.apple.security.device.camera';

it.each(['entitlements', 'entitlementsInherit'])(
  'enables camera and microphone capture in the Mac %s file',
  field => {
    const xml = readFileSync(mac[field], 'utf8');
    const grants = plist.parse(xml);
    expect(grants).toMatchObject({
      'com.apple.security.device.audio-input': true,
      [camera]: true,
    });
    checkMacEntitlements(mac[field], xml);
  },
);

it('explains why a code part needs the camera in the macOS prompt', () => {
  expect(mac.extendInfo.NSCameraUsageDescription).toMatch(/code part/i);
});

it('rejects a signature with a missing or disabled camera entitlement', () => {
  const grants = plist.parse(readFileSync(mac.entitlements, 'utf8'));
  delete grants[camera];
  const check = () => checkMacEntitlements('den-kit.app', plist.build(grants));
  expect(check).toThrow(camera);
  grants[camera] = false;
  expect(check).toThrow(camera);
});
