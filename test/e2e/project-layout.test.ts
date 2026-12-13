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
  const draft = (await editor.inputValue()) + '\n  ';
  await editor.fill(draft);
  const workspace = page.getByTestId('workspace');
  const bounds = await workspace.boundingBox();
  const open = page.getByTestId('assets-open');
  assert.equal(await page.getByTestId('inspector-open').count(), 0);
  await open.click();
  assert.ok(await page.getByTestId('asset-panel').isVisible());
  assert.equal(await page.getByTestId('inspector-tab').count(), 0);
  assert.deepEqual(await workspace.boundingBox(), bounds);
  await page.getByTestId('assets-close').click();
  assert.ok(await editor.evaluate(el => document.activeElement === el));
  assert.equal(await editor.inputValue(), draft);
  const terminal = page.getByTestId('pod-command');
  await terminal.click();
  await terminal.fill('git log');
  await open.click();
  await page.getByTestId('assets-close').click();
  assert.ok(await terminal.evaluate(el => document.activeElement === el));
  assert.equal(await terminal.inputValue(), 'git log');
  assert.ok(await log.getByText('Project log entry 60').isVisible());
  assert.equal(await editor.inputValue(), draft);
  assert.deepEqual(errors, []);
});
