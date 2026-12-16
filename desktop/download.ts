// The desktop save dialog is for the files den-kit's own page makes: exports and recordings.
import { app, type DownloadItem } from 'electron';
import { join } from 'node:path';
import { APP_ORIGIN } from './renderer-server.ts';

export function handleDownload(
  item: Pick<DownloadItem, 'getURL' | 'cancel' | 'getFilename' | 'setSaveDialogOptions'>,
  fromAppWindow: boolean,
) {
  const url = URL.parse(item.getURL());
  if (!fromAppWindow || url?.protocol !== 'blob:' || url.origin !== APP_ORIGIN) {
    item.cancel();
    return;
  }
  item.setSaveDialogOptions({
    title: /\.(wav|mp4)$/.test(item.getFilename()) ? 'Save recording' : 'Export den-kit work',
    defaultPath: join(app.getPath('documents'), item.getFilename()),
  });
}
