// The desktop save dialog is for blob exports from den-kit's own page.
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
    title: 'Export den-kit work',
    defaultPath: join(app.getPath('documents'), item.getFilename()),
  });
}
