// Only an editor paired with a work site may embed code parts.
import { expect, it } from 'vite-plus/test';
import { workOrigin } from '../../web/work-origin.ts';

it('selects work origins by the page origin and reserves loopback for development', () => {
  const label = '0123456789abcdef0123456789abcdef';
  expect(workOrigin('https://den-kit.app')!(label)).toBe(`https://${label}.den-kit.com`);
  expect(workOrigin('https://den-kit.app')!('*')).toBe('https://*.den-kit.com');
  expect(workOrigin('http://127.0.0.1:5180', true)!(label)).toBe(`http://${label}.localhost:5180`);
  for (const page of ['http://127.0.0.1:5180', 'http://den-kit.app', 'https://den-kit.app.example'])
    expect(workOrigin(page)).toBeNull();
});
