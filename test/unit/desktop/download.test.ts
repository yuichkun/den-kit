import { join } from 'node:path';
import { expect, it, vi } from 'vite-plus/test';
import { handleDownload } from '../../../desktop/download.ts';
import { APP_ORIGIN } from '../../../desktop/renderer-server.ts';

vi.mock('electron', () => ({ app: { getPath: () => 'Documents' } }));

function download(url: string, filename = 'example.denkit') {
  return {
    getURL: () => url,
    getFilename: () => filename,
    cancel: vi.fn(),
    setSaveDialogOptions: vi.fn(),
  };
}

const appBlob = `blob:${APP_ORIGIN}/example`;

it.each(['example.denkit', 'my-parts.denkit-parts.json'])(
  'offers the save dialog for an app export of %s',
  filename => {
    const item = download(appBlob, filename);
    handleDownload(item, true);
    expect(item.setSaveDialogOptions).toHaveBeenCalledWith({
      title: 'Export den-kit work',
      defaultPath: join('Documents', filename),
    });
    expect(item.cancel).not.toHaveBeenCalled();
  },
);

it.each(['Bass.wav', 'Bass.mp4'])('offers the save dialog for the recording %s', filename => {
  const item = download(appBlob, filename);
  handleDownload(item, true);
  expect(item.setSaveDialogOptions).toHaveBeenCalledWith({
    title: 'Save recording',
    defaultPath: join('Documents', filename),
  });
});

it.each([
  [appBlob, false],
  ['blob:http://example.localhost:5247/example', true],
  ['blob:http://127.0.0.1/example', true],
  ['blob:null/example', true],
  [`${APP_ORIGIN}/example`, true],
  ['https://example.test/example', true],
  ['data:text/plain,example', true],
  ['', true],
] as const)('cancels %j (from app window: %s) before offering to save', (url, fromAppWindow) => {
  const item = download(url);
  handleDownload(item, fromAppWindow);
  expect(item.cancel).toHaveBeenCalledOnce();
  expect(item.setSaveDialogOptions).not.toHaveBeenCalled();
});
