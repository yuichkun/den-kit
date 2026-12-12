// The Project terminal scrolls independently of the files and their editor.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PodSession } from '../../src/workspace/pod-session.ts';
import { openKit, startHarness, waitCompiled } from './harness.ts';

test('a long terminal log keeps the Project files and editor in reach', async t => {
  const h = await startHarness({ bridge: false, pod: true });
  t.after(() => h.close());
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('view-project').click();
  await page.getByTestId('network-panel').waitFor();
  const files = page.getByTestId('project-files');
  const log = page.getByTestId('pod-log');
  const height = await files.evaluate(el => el.clientHeight);

  await page.evaluate(() => {
    const { pod } = (window as unknown as { __kit: { pod: PodSession } }).__kit;
    for (let i = 1; i <= 60; i++) pod.note(`Project log entry ${i}`);
  });
  await log.getByText('Project log entry 60').waitFor();
  assert.equal(await files.evaluate(el => el.clientHeight), height);
  assert.ok(await log.evaluate(el => el.clientHeight > 0 && el.scrollHeight > el.clientHeight));
  await files.getByRole('button', { name: 'package.json', exact: true }).click();
  const editor = page.getByTestId('file-text');
  await editor.click();
  assert.ok(JSON.parse(await editor.inputValue()).scripts);
  await page.getByTestId('pod-command').click();
  assert.deepEqual(errors, []);
});
