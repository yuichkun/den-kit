// What a release or a deployment says about the data den-kit may send.
import { expect, it } from 'vite-plus/test';
import { crashDsn, dataSettings } from '../../../consent/settings.ts';

const given = {
  receiver: ' Example Inc. ',
  contact: 'data@example.test',
  crashReports: 'https://key@reports.test/7',
};

it('takes a receiver, a contact to write to and where crash reports go', () => {
  expect(dataSettings(given)).toEqual({
    receiver: 'Example Inc.',
    contact: 'data@example.test',
    crashReports: 'https://key@reports.test/7',
  });
});

it('sends no crash reports without a Sentry DSN', () => {
  for (const crashReports of [undefined, null, '', 'reports', 'http://key@reports.test/7'])
    expect(dataSettings({ ...given, crashReports })).toMatchObject({ crashReports: null });
  expect(crashDsn('https://key:secret@reports.test/7')).toBeNull();
  expect(crashDsn('https://reports.test/7')).toBeNull();
  expect(crashDsn('https://key@reports.test/project')).toBeNull();
});

it('is nothing without a receiver and an email address to write to', () => {
  for (const bad of [
    { receiver: undefined },
    { receiver: '   ' },
    { receiver: 'x'.repeat(81) },
    { receiver: 'Example\nInc.' },
    { contact: null },
    { contact: 'example.test' },
    { contact: 'data@example' },
    { contact: 'data @example.test' },
    { contact: '<data@example.test>' },
  ])
    expect(dataSettings({ ...given, ...bad })).toBeNull();
  expect(dataSettings({})).toBeNull();
});
