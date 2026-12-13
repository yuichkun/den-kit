import { expect, it } from 'vite-plus/test';
import { fixtureBuild } from '../../helpers/fixture-build.ts';

it('keeps the test documents and their media types in a stored build', async () => {
  const files: Record<string, [string, string]> = {
    'part.html': ['text/html', '<p>Meter</p>'],
    'assets/part.js': ['text/javascript', '// meter'],
    'assets/worker.js': ['text/javascript', '// timing'],
  };
  const { build, content } = await fixtureBuild(async name => {
    const [type, body] = files[name];
    return new Response(body, { headers: { 'content-type': type } });
  });
  expect(Object.keys(build)).toEqual(Object.keys(files));
  for (const [name, [type, body]] of Object.entries(files)) {
    expect(build[name].type).toBe(type);
    const bytes = content(build[name].hash);
    expect(bytes).toEqual(new TextEncoder().encode(body));
  }
  expect(content('missing')).toBeNull();
});

it('reports a missing fixture at setup', async () => {
  await expect(fixtureBuild(async () => new Response(null, { status: 404 }))).rejects.toThrow(
    'Missing fixture file: part.html (404)',
  );
});
