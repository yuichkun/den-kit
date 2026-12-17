// The editor page carries the values the deployment passes in, and nothing else names one.
import { expect, it } from 'vite-plus/test';
import { answerPage } from '../../web/answer.ts';
import { deploymentMeta, readDeployment } from '../../web/deployment.ts';
import { pageContract, pageFiles, pageOrigins } from '../page-contract.ts';

it('answers the editor page and its files with the given origins', async () => {
  await pageContract(request => answerPage(request, pageOrigins, pageFiles));
});

it('offers no code parts or accounts when the deployment names none', async () => {
  const origins = { page: pageOrigins.page, work: null, account: null };
  const response = await answerPage(new Request(origins.page + '/'), origins, pageFiles);
  expect(response.headers.get('content-security-policy')).toBe("frame-src 'none'");
  expect(await response.text()).not.toContain('<meta name="den-kit-');
});

it('refuses origins it cannot use', async () => {
  for (const origins of [
    { ...pageOrigins, page: 'https://page.test/editor' },
    { ...pageOrigins, account: 'account.test' },
    { ...pageOrigins, work: 'https://works.test' },
    { ...pageOrigins, work: 'https://*.works.test/path' },
    { ...pageOrigins, work: 'https://a.*.works.test' },
  ])
    await expect(
      answerPage(new Request(pageOrigins.page + '/'), origins, pageFiles),
    ).rejects.toThrow('answerPage needs origins');
});

it('reads back the values it writes, escaped', () => {
  const deployment = { work: 'https://*.works.test', account: 'https://account.test/"><script>' };
  const meta = deploymentMeta(deployment);
  expect(meta).not.toContain('<script>');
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
  const document = {
    querySelector: (selector: string) => {
      const name = /^meta\[name="([^"]+)"\]$/.exec(selector)?.[1];
      return name && head.has(name) ? { content: head.get(name) } : null;
    },
  } as unknown as Pick<Document, 'querySelector'>;
  expect(readDeployment(document)).toEqual(deployment);
  expect(readDeployment({ querySelector: () => null } as unknown as Document)).toEqual({
    work: null,
    account: null,
  });
});
