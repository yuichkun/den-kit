// Opt-in check against the local account service, which also receives usage data: what the
// browser editor and the app send after a yes arrives, a no has it deleted, and a signed-in
// person's answer is their account's. A stand-in takes the browser editor's crash reports: a
// second window stops sending them once they are turned off in the first. It uses fresh browser
// and app profiles.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { chromium, _electron as electron, type Page, type Response } from 'playwright';
import { preview } from 'vite';

const local = 'http://localhost:5173';
const receiver = {
  KIT_DATA_RECEIVER: 'Example Studio',
  KIT_DATA_CONTACT: 'privacy@example.com',
  KIT_DATA_POLICY: 'https://example.com/privacy',
};
const settings = { KIT_ACCOUNT_ORIGIN: local, ...receiver };

/** The answers of the account service to requests for `path`, in the order they came. */
function answers(page: Page, path: string) {
  const seen: Response[] = [];
  let taken = 0;
  page.context().on('response', response => {
    if (new URL(response.url()).pathname === path) seen.push(response);
  });
  /** The next answer that was not taken yet. */
  return async (timeout = 90_000): Promise<Response> => {
    const until = Date.now() + timeout;
    while (seen.length <= taken) {
      assert.ok(Date.now() < until, `No answer to ${path} in time.`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return seen[taken++]!;
  };
}

const installId = (page: Page) => page.getByTestId('settings-install-id');

it('sends usage data after a yes, has it deleted with a no, and follows the account', async t => {
  Object.assign(process.env, settings);
  t.after(() => {
    for (const key of Object.keys(settings)) delete process.env[key];
  });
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
  // A person nobody has signed in as before: their account has no answer yet.
  const email = `usage-${randomUUID()}@example.com`;
  await page.route(local + '/auth/fake/start?**', async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    const callback = new URL(response.headers().location!, local);
    callback.searchParams.set('email', email);
    await route.fulfill({ response, headers: { ...response.headers(), location: callback.href } });
  });
  const batches = answers(page, '/v1/usage/batch');
  const forgets = answers(page, '/v1/usage/forget');
  const consents = answers(page, '/v1/consent');
  /** The answer to the next request that gives the account an answer. */
  const given = async () => {
    for (;;) {
      const answer = await consents();
      if (answer.request().method() === 'PUT') return answer;
    }
  };
  const usage = page.getByTestId('settings-data-usage');
  const ofAccount = page.getByTestId('settings-data-account');
  async function signIn() {
    await page.getByTestId('settings-account').click();
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    await page.waitForURL(local + '/auth/sign-in?**');
    await page.getByRole('link', { name: /Continue with a test account/ }).click();
    await page.waitForURL(url.href);
    // The page that comes back from the sign-in shows Settings.
    await page.getByText(email, { exact: true }).waitFor();
    await page.getByTestId('settings-data').click();
    await ofAccount.waitFor();
  }
  await page.goto(url.href);

  // The question comes first, with nothing checked.
  const question = page.getByTestId('data-consent');
  await question.waitFor();
  assert.equal(await question.locator('input[type=checkbox]:checked').count(), 0);
  assert.equal(
    await question.getByRole('link', { name: 'Privacy policy' }).getAttribute('href'),
    settings.KIT_DATA_POLICY,
  );
  await page.getByTestId('data-consent-usage').check();
  await page.getByTestId('data-consent-continue').click();
  await question.waitFor({ state: 'detached' });

  // What den-kit records is sent a minute after the first record, and the service takes it.
  await page.getByTestId('start-overlay').click();
  const first = await batches();
  assert.equal(first.status(), 200);
  const sent = first.request().postDataJSON() as {
    install: string;
    app: Record<string, unknown>;
    records: { name: string }[];
  };
  assert.equal((await first.json()).accepted, sent.records.length);
  assert.ok(sent.records.some(record => record.name === 'app.start'));
  assert.equal(sent.app.host, 'web');
  await page.getByTestId('desktop-settings-open').click();
  await page.getByTestId('settings-data').click();
  assert.equal(await installId(page).textContent(), sent.install);

  // A no has the service delete what this browser sent.
  await usage.uncheck();
  const forgotten = await forgets();
  assert.equal(forgotten.status(), 204);
  assert.deepEqual(forgotten.request().postDataJSON(), { install: sent.install });
  await installId(page).waitFor({ state: 'detached' });

  // A new yes goes on under another ID, and signing in makes it the account's answer.
  await usage.check();
  const second = await installId(page).textContent();
  assert.notEqual(second, sent.install);
  await signIn();
  const kept = await given();
  assert.equal(kept.status(), 200);
  const initial = (await kept.json()).consent;
  assert.match(initial.write_id, /^[a-f0-9-]{36}$/);
  const scope = kept.request().postDataJSON().if_scope;
  assert.match(scope, /^[a-f0-9]{64}$/);
  assert.deepEqual(kept.request().postDataJSON(), {
    consent: { usage: true, crashes: false, version: 1 },
    if_updated_at: null,
    if_scope: scope,
    write_id: initial.write_id,
  });
  assert.equal(await installId(page).textContent(), second);

  // A no while signed in is the account's, and has what was sent deleted.
  await usage.uncheck();
  const off = await given();
  assert.equal(off.status(), 200);
  const updated = (await off.json()).consent;
  assert.match(updated.write_id, /^[a-f0-9-]{36}$/);
  assert.notEqual(updated.write_id, initial.write_id);
  assert.deepEqual(off.request().postDataJSON(), {
    consent: { usage: false, crashes: false, version: 1 },
    if_updated_at: initial.updated_at,
    if_scope: scope,
    write_id: updated.write_id,
  });
  assert.deepEqual((await forgets()).request().postDataJSON(), { install: second });

  // Signed out, this browser has its own answer again. Its yes does not outlast the next sign-in:
  // the account's no stops it, and has what it sent under its own yes deleted too.
  await page.getByTestId('settings-account').click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in with Google' }).waitFor();
  await page.getByTestId('settings-data').click();
  await ofAccount.waitFor({ state: 'detached' });
  assert.equal(await usage.isChecked(), false);
  await usage.check();
  const third = await installId(page).textContent();
  assert.ok(third && third !== second);
  await signIn();
  const followed = await forgets();
  assert.equal(followed.status(), 204);
  assert.deepEqual(followed.request().postDataJSON(), { install: third });
  assert.equal(await usage.isChecked(), false);
  assert.equal(await installId(page).count(), 0);

  // Close Settings while sign-out is pending. The editor keeps the warning through
  // the account check when Settings opens again, and until the person dismisses it.
  const endpoint = local + '/v1/consent';
  const notice = page.getByTestId('data-notice');
  const open = page.getByTestId('desktop-settings-open');
  const close = page.getByRole('button', { name: 'Close settings' });
  const warning = /data settings may not have reached your account/i;
  async function turnOffOffline() {
    await page.route(endpoint, route => route.abort());
    await Promise.all([
      page.waitForEvent('requestfailed', request => request.url() === endpoint),
      usage.uncheck(),
    ]);
    await installId(page).waitFor({ state: 'detached' });
  }
  await usage.check();
  assert.equal((await given()).status(), 200);
  await turnOffOffline();
  await page.getByTestId('settings-account').click();
  const signOut = local + '/auth/sign-out';
  let finish!: () => void;
  const closed = new Promise<void>(resolve => (finish = resolve));
  await page.route(signOut, async route => {
    await closed;
    await route.continue();
  });
  await Promise.all([
    page.waitForRequest(signOut),
    page.getByRole('button', { name: 'Sign out', exact: true }).click(),
  ]);
  await close.click();
  finish();
  await notice.filter({ hasText: warning }).waitFor();
  await page.unroute(endpoint);
  await page.getByTestId('start-overlay').click();
  await open.click();
  await page.getByTestId('settings-account').click();
  await page.getByRole('button', { name: 'Sign in with Google' }).waitFor();
  await page.getByRole('alert').filter({ hasText: warning }).waitFor();
  await close.click();
  await page.getByTestId('data-notice-ok').click();
  await notice.waitFor({ state: 'detached' });

  // Lose the session with a change waiting to be sent, without pressing Sign out.
  await open.click();
  await signIn();
  await turnOffOffline();
  await page.context().clearCookies();
  await page.unroute(endpoint);
  const [expired] = await Promise.all([page.waitForResponse(endpoint), page.reload()]);
  assert.equal(expired.status(), 401);
  await notice.filter({ hasText: warning }).waitFor();
  await page.reload();
  await notice.filter({ hasText: warning }).waitFor();
  await page.getByTestId('data-notice-ok').click();
  await notice.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByTestId('start-overlay').click();
  await open.click();
  await page.getByTestId('settings-data').click();
  assert.equal(await usage.isChecked(), false);
  await close.click();
  assert.equal(await notice.count(), 0);
});

it('sends no crash report from a second window once they are turned off in the first', async t => {
  const crashes = {
    ...settings,
    KIT_CRASH_REPORTS: 'https://publickey@reports.test/1',
    KIT_CRASH_ENVIRONMENT: 'usage-test',
  };
  Object.assign(process.env, crashes);
  t.after(() => {
    for (const key of Object.keys(crashes)) delete process.env[key];
  });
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
  const context = await browser.newContext();
  /** What the stand-in for Sentry was sent. */
  const reported: string[] = [];
  await context.route('https://reports.test/**', async route => {
    reported.push(route.request().postData() ?? '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: '{}',
    });
  });
  /** An error nobody catches in `page`. */
  const fail = (page: Page, message: string) =>
    page.evaluate(text => {
      setTimeout(() => {
        throw new Error(text);
      });
    }, message);
  const got = (message: string) => reported.some(report => report.includes(message));
  /** Has `page` fail until a report of it arrives: Sentry takes errors only once the page has loaded it. */
  const reports = async (page: Page, message: string) => {
    for (const until = Date.now() + 30_000; !got(message);) {
      assert.ok(Date.now() < until, `No report of "${message}" in time.`);
      await fail(page, message);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  };

  const first = await context.newPage();
  await first.goto(url.href);
  await first.getByTestId('data-consent-crashes').check();
  await first.getByTestId('data-consent-continue').click();
  await first.getByTestId('data-consent').waitFor({ state: 'detached' });
  await first.getByTestId('start-overlay').click();

  // den-kit does not start in a second window. Its own errors are reported while reports are on.
  const second = await context.newPage();
  await second.goto(url.href);
  await second.getByTestId('work-refused').waitFor();
  assert.equal(await second.getByTestId('data-consent').count(), 0);
  await reports(second, 'second window while on');
  // Reports name the environment the deployment gives them.
  assert.ok(reported.some(report => report.includes('"environment":"usage-test"')));

  // Settings takes changes again once den-kit's storage has the answer.
  const setting = first.locator('[data-testid="settings-data-crashes"]:enabled');
  await first.getByTestId('desktop-settings-open').click();
  await first.getByTestId('settings-data').click();
  await setting.uncheck();
  await setting.waitFor();
  await fail(second, 'second window while off');
  await fail(first, 'first window while off');

  // A report of an error made after those arrives, so they were not sent later either.
  await setting.check();
  await setting.waitFor();
  await reports(second, 'second window on again');
  assert.ok(!got('window while off'));
});

/** A request the app's main process made to the account service, and the answer it got. */
interface Call {
  path: string;
  status: number;
  sent: string | null;
  answer: string;
}

it('sends usage data from the app after a yes, and has it deleted with a no', async t => {
  const profile = mkdtempSync(join(tmpdir(), 'den-kit-usage-'));
  const app = await electron.launch({
    args: ['.desktop-build/app/main.cjs'],
    chromiumSandbox: true,
    env: {
      ...process.env,
      ...receiver,
      KIT_ACCOUNT_API: local,
      KIT_WEB_ORIGIN: 'https://page.test',
      KIT_DESKTOP_USER_DATA: profile,
      KIT_DESKTOP_CHECK_PORT: '5298',
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  });
  // The main process makes the page's requests to the service. They are read there.
  await app.evaluate(() => {
    const calls: Call[] = [];
    (globalThis as unknown as { usageCalls: Call[] }).usageCalls = calls;
    const send = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const response = await send(input, init);
      const body = init?.body;
      calls.push({
        path: new URL(input instanceof Request ? input.url : input).pathname,
        status: response.status,
        sent: body instanceof Uint8Array ? Buffer.from(body).toString() : null,
        answer: await response.clone().text(),
      });
      return response;
    };
  });
  let taken = 0;
  /** The next call to `path` that was not taken yet. */
  const call = async (path: string, timeout = 90_000): Promise<Call> => {
    for (const until = Date.now() + timeout; ;) {
      const calls = await app.evaluate(
        () => (globalThis as unknown as { usageCalls: Call[] }).usageCalls,
      );
      const index = calls.findIndex((made, at) => at >= taken && made.path === path);
      if (index >= 0) {
        taken = index + 1;
        return calls[index]!;
      }
      assert.ok(Date.now() < until, `No call to ${path} in time.`);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  };
  const page = await app.firstWindow();

  const question = page.getByTestId('data-consent');
  await question.waitFor();
  assert.equal(await question.locator('input[type=checkbox]:checked').count(), 0);
  await page.getByTestId('data-consent-usage').check();
  await page.getByTestId('data-consent-continue').click();
  await question.waitFor({ state: 'detached' });

  const first = await call('/v1/usage/batch');
  assert.equal(first.status, 200);
  const sent = JSON.parse(first.sent!) as {
    install: string;
    app: Record<string, unknown>;
    records: { name: string }[];
  };
  assert.equal(JSON.parse(first.answer).accepted, sent.records.length);
  assert.ok(sent.records.some(record => record.name === 'app.start'));
  assert.equal(sent.app.host, 'desktop');
  await page.getByTestId('start-settings').click();
  await page.getByTestId('settings-data').click();
  assert.equal(await installId(page).textContent(), sent.install);

  await page.getByTestId('settings-data-usage').uncheck();
  const forgotten = await call('/v1/usage/forget');
  assert.equal(forgotten.status, 204);
  assert.deepEqual(JSON.parse(forgotten.sent!), { install: sent.install });
  await installId(page).waitFor({ state: 'detached' });
});
