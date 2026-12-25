// The editor page carries the values the deployment passes in, and nothing else names one.
import { expect, it } from 'vite-plus/test';
import { answerPage, type PageOrigins } from '../../web/answer.ts';
import { deploymentMeta, readDeployment } from '../../web/deployment.ts';
import { pageContract, pageFiles, pageOrigins } from '../page-contract.ts';

it('answers the editor page and its files with the given origins', async () => {
  await pageContract(request => answerPage(request, pageOrigins, pageFiles));
});

it('offers no code parts, accounts or app when the deployment says so', async () => {
  const origins = { ...pageOrigins, work: null, account: null, app: null };
  const response = await answerPage(new Request(origins.page + '/'), origins, pageFiles);
  expect(response.headers.get('content-security-policy')).toBe("frame-src 'none'");
  expect((await response.text()).match(/<meta [^>]*>/g)).toEqual([
    `<meta name="den-kit-share-origin" content="${origins.share}">`,
  ]);
});

it('stops when the deployment leaves a value out', async () => {
  for (const name of Object.keys(pageOrigins) as (keyof PageOrigins)[]) {
    const origins = { ...pageOrigins };
    delete (origins as Partial<PageOrigins>)[name];
    await expect(
      answerPage(new Request(pageOrigins.page + '/'), origins, pageFiles),
      name,
    ).rejects.toThrow('answerPage needs');
  }
});

it('refuses origins it cannot use', async () => {
  for (const origins of [
    { ...pageOrigins, page: 'https://page.test/editor' },
    { ...pageOrigins, account: 'account.test' },
    { ...pageOrigins, share: 'https://links.test/s' },
    { ...pageOrigins, work: 'https://works.test' },
    { ...pageOrigins, work: 'https://*.works.test/path' },
    { ...pageOrigins, work: 'https://a.*.works.test' },
  ])
    await expect(
      answerPage(new Request(pageOrigins.page + '/'), origins, pageFiles),
    ).rejects.toThrow('answerPage needs origins');
});

it('refuses a page for the desktop app that is not https', async () => {
  for (const app of ['http://site.test/', 'javascript:alert(1)', ''])
    await expect(
      answerPage(new Request(pageOrigins.page + '/'), { ...pageOrigins, app }, pageFiles),
    ).rejects.toThrow('answerPage needs the https page');
});

it('gives the page what the deployment says about the data den-kit may send', async () => {
  const crashReports = { dsn: 'https://key@reports.test/7', environment: 'staging' };
  const data = {
    receiver: 'Example & Co.',
    contact: 'data@example.test',
    policy: 'https://example.test/privacy',
    crashReports,
  };
  const response = await answerPage(
    new Request(pageOrigins.page + '/'),
    { ...pageOrigins, data },
    pageFiles,
  );
  expect(await response.text()).toContain(
    '<meta name="den-kit-data-receiver" content="Example &amp; Co."><meta name="den-kit-data-contact" content="data@example.test"><meta name="den-kit-data-policy" content="https://example.test/privacy"><meta name="den-kit-crash-reports" content="https://key@reports.test/7"><meta name="den-kit-crash-environment" content="staging"></head>',
  );
  const none = await answerPage(
    new Request(pageOrigins.page + '/'),
    { ...pageOrigins, data: { ...data, crashReports: null } },
    pageFiles,
  );
  expect(await none.text()).not.toContain('<meta name="den-kit-crash-');
  for (const bad of [
    { ...data, receiver: '' },
    { ...data, contact: 'not an address' },
    { ...data, policy: 'http://example.test/privacy' },
    { ...data, crashReports: { ...crashReports, dsn: 'http://key@reports.test/7' } },
    { ...data, crashReports: { ...crashReports, dsn: 'https://reports.test/7' } },
    { ...data, crashReports: { ...crashReports, environment: '' } },
    { ...data, crashReports: { ...crashReports, environment: 'pre view' } },
  ])
    await expect(
      answerPage(new Request(pageOrigins.page + '/'), { ...pageOrigins, data: bad }, pageFiles),
    ).rejects.toThrow('answerPage needs, to send data');
});

/** A page with `meta` in its head. */
function pageWith(meta: string) {
  const head = new Map(
    [...meta.matchAll(/<meta name="([^"]+)" content="([^"]*)">/g)].map(([, name, content]) => [
      name,
      content!
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&'),
    ]),
  );
  return {
    querySelector: (selector: string) => {
      const name = /^meta\[name="([^"]+)"\]$/.exec(selector)?.[1];
      return name && head.has(name) ? { content: head.get(name) } : null;
    },
  } as unknown as Pick<Document, 'querySelector'>;
}

it('reads back the values it writes, escaped', () => {
  const share = 'https://links.test';
  const deployment = {
    work: 'https://*.works.test',
    account: 'https://account.test/"><script>',
    share,
    app: 'https://site.test/?a=1&b=2#download',
    data: {
      receiver: 'Example "Sound" <Co.>',
      contact: 'data@example.test',
      policy: 'https://example.test/privacy?a=1&b=2',
      crashReports: { dsn: 'https://key@reports.test/7', environment: 'production' },
    },
  };
  const meta = deploymentMeta(deployment);
  expect(meta).not.toContain('<script>');
  expect(readDeployment(pageWith(meta))).toEqual(deployment);
  const none = { work: null, account: null, share, app: null, data: null };
  expect(readDeployment(pageWith(deploymentMeta(none)))).toEqual(none);
});

it('does not open a page whose server passed no values', () => {
  expect(() => readDeployment(pageWith(''))).toThrow('share links');
});
