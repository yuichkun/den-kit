// Opt-in check against the local account service, using fresh browser and app profiles.
// Only the OS browser handoff is intercepted so Playwright can follow it in Chromium.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { chromium, _electron as electron, type Page } from 'playwright';
import { preview } from 'vite';
import type { KitSession } from '../src/editor/session.ts';
import type { Account } from '../src/host/index.ts';

const local = 'http://localhost:5173';
const email = 'test@example.com';
const signIn = (page: Page) => page.getByRole('button', { name: 'Sign in with Google' });
const signOut = (page: Page) => page.getByRole('button', { name: 'Sign out', exact: true });
const continueSignIn = async (page: Page) => {
  assert.equal(new URL(page.url()).origin, local);
  await page.getByRole('link', { name: /Continue with a test account/ }).click();
};

async function checkAccount(page: Page, signedIn: boolean) {
  await (signedIn ? signOut(page) : signIn(page)).waitFor();
  const result = await page.evaluate(async () => {
    const account = (window as unknown as { __kit: KitSession }).__kit.host!.account as Account;
    const state = await account.state();
    const response = await account.fetch('/v1/me');
    return {
      state,
      status: response.status,
      data: await response.json(),
      headers: [...response.headers],
      exposed: Object.keys(window.denKitShell?.account ?? {}).sort(),
      saved: [localStorage, sessionStorage, document.cookie],
    };
  });
  // The renderer can see the account and device ID, never a bearer credential.
  assert.ok(
    !/access_token|code_verifier|\b[\da-f]{64}\b|Bearer [\w-]+/i.test(JSON.stringify(result)),
  );
  if (result.exposed.length)
    assert.deepEqual(result.exposed, [
      'abort',
      'fetch',
      'openShare',
      'signIn',
      'signOut',
      'state',
      'webOrigin',
    ]);
  assert.equal(result.status, signedIn ? 200 : 401);
  if (signedIn) {
    assert.deepEqual(result.state, { signedIn: true, email, features: [] });
    assert.equal(result.data.account.email, email);
    await page.getByText(email, { exact: true }).waitFor();
  } else {
    assert.deepEqual(result.state, { signedIn: false, features: [] });
    assert.equal(result.data.error, 'not_signed_in');
  }
  return result.data.device_id as string | undefined;
}

it('returns to the same web work with an HttpOnly session and clears it on sign-out', async t => {
  process.env.KIT_ACCOUNT_ORIGIN = local;
  t.after(() => delete process.env.KIT_ACCOUNT_ORIGIN);
  const server = await preview({
    mode: 'web',
    preview: { host: '127.0.0.1', port: 0 },
    logLevel: 'error',
  });
  t.after(() => server.close());
  const url = new URL(server.resolvedUrls!.local[0]!);
  url.hostname = 'localhost';
  url.searchParams.set('noStart', '1');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url.href);
  await page.getByTestId('start-overlay').click();
  await page.getByTestId('desktop-settings-open').click();
  await page.getByTestId('settings-account').click();
  await checkAccount(page, false);
  const work = () => (window as unknown as { __kit: KitSession }).__kit.doc.value.name;
  await page.evaluate(() => {
    (window as unknown as { __kit: KitSession }).__kit.commit([
      { op: 'setName', name: 'Test beat' },
    ]);
  });
  await signIn(page).click();
  await page.waitForURL(local + '/auth/sign-in?**');
  await continueSignIn(page);
  await checkAccount(page, true);
  assert.equal(page.url(), url.href);
  assert.equal(await page.evaluate(work), 'Test beat');
  const cookies = await page.context().cookies(local);
  const session = cookies.find(c => c.httpOnly && /^[a-f0-9]{64}$/i.test(c.value));
  assert.ok(session);
  const { origins } = await page.context().storageState({ indexedDB: true });
  assert.ok(!JSON.stringify(origins).includes(session.value));
  await signOut(page).click();
  await checkAccount(page, false);
  assert.equal(page.url(), url.href);
});

it('keeps the app session across restarts and the device across sign-outs', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'den-kit-accounts-'));
  // Playwright forces Linux to use plaintext. Let Electron select the OS keyring.
  const entry = '.desktop-build/app/check-accounts.cjs';
  writeFileSync(
    entry,
    `require('electron').app.commandLine.removeSwitch('password-store');
require('./main.cjs');`,
  );
  t.after(() => rmSync(entry, { force: true }));
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const system = await browser.newPage();
  const launch = () =>
    electron.launch({
      args: [entry],
      chromiumSandbox: true,
      env: {
        ...process.env,
        KIT_ACCOUNT_API: local,
        KIT_WEB_ORIGIN: 'https://page.test',
        KIT_DESKTOP_USER_DATA: profile,
        KIT_DESKTOP_CHECK_PORT: '5299',
      },
    });
  let app = await launch();
  t.after(async () => {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  });
  const open = async () => {
    const page = await app.firstWindow();
    await page.getByTestId('start-settings').click();
    return page;
  };
  const connect = async (page: Page) => {
    const url = app.evaluate(
      ({ shell }) =>
        new Promise<string>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error('Sign-in did not open the browser. Check secure storage.')),
            20000,
          );
          shell.openExternal = async address => {
            clearTimeout(timer);
            resolve(address);
          };
        }),
    );
    const [address] = await Promise.all([url, signIn(page).click()]);
    const authorize = new URL(address);
    assert.equal(authorize.origin + authorize.pathname, local + '/auth/authorize');
    await system.goto(authorize.href);
    await continueSignIn(system);
    return checkAccount(page, true);
  };
  let page = await open();
  await checkAccount(page, false);
  const device = await connect(page);
  assert.ok(device);
  await app.close();
  app = await launch();
  page = await open();
  assert.equal(await checkAccount(page, true), device);
  await signOut(page).click();
  await checkAccount(page, false);
  assert.equal(await connect(page), device);
  await signOut(page).click();
  await checkAccount(page, false);
});
