import { afterEach, describe, expect, it } from 'vite-plus/test';
import { createPackage } from '@electron/asar';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { checkRelease, tagsFromRemote, type ReleaseFacts } from '../../scripts/release-check.ts';
import { parseVersion, prepareVersion } from '../../scripts/release-version.ts';
import {
  checkDraftAssets,
  packageDigest,
  planPublish,
  releaseFiles,
  verifiedAssets,
} from '../../scripts/release-publish.ts';
import {
  checkKeylessResources,
  packageNames,
  parseUpdateInfo,
} from '../../scripts/check-desktop-artifacts.ts';
import {
  mergedPullNumber,
  releasePullRequest,
  type PullRequestSummary,
} from '../../scripts/release-pr.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const facts = (overrides: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  branch: 'release/v0.2.0',
  sha: 'a'.repeat(40),
  sameTree: true,
  versions: {
    'package.json': '0.2.0',
    'package-lock.json': '0.2.0',
    'package-lock.json root': '0.2.0',
  },
  tags: { 'v0.1.0': 'b'.repeat(40) },
  changelog: '# Changelog\n\n## 0.2.0 — 2026-11-01\n\n- Changes.\n',
  ...overrides,
});

describe('keyless desktop packages', () => {
  it.each(['den-kit.app/Contents/Resources', 'win-unpacked/resources'])(
    'rejects operator files in %s and its app archive',
    async layout => {
      const root = mkdtempSync(join(tmpdir(), 'desktop-resources-'));
      roots.push(root);
      const resources = join(root, layout);
      const app = join(root, 'app');
      mkdirSync(resources, { recursive: true });
      mkdirSync(app);
      writeFileSync(join(app, 'package.json'), '{}');
      await createPackage(app, join(resources, 'app.asar'));
      expect(() => checkKeylessResources(resources)).not.toThrow();
      writeFileSync(join(resources, 'operator.json'), '{}');
      expect(() => checkKeylessResources(resources)).toThrow('operator.json');
      const archived = join(root, 'archived', layout);
      mkdirSync(archived, { recursive: true });
      writeFileSync(join(app, 'operator.json'), JSON.stringify({ browserPodKey: 'fixture' }));
      await createPackage(app, join(archived, 'app.asar'));
      expect(() => checkKeylessResources(archived)).toThrow('operator.json');
    },
  );

  it('builds the web client and exercises BrowserPod on both packaged desktop apps without a key', () => {
    const yaml = createRequire(import.meta.url)('js-yaml');
    const workflow = (name: string) =>
      readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
    const ci = workflow('ci');
    expect(ci + workflow('release')).not.toContain('BROWSERPOD_API_KEY');
    const { jobs } = yaml.load(ci);
    expect(jobs.suites.steps).toContainEqual(
      expect.objectContaining({ run: expect.stringContaining('vp run web:build') }),
    );
    for (const name of ['desktop-package', 'windows-installer']) {
      const smoke = jobs[name].steps.find((step: { run?: string }) =>
        step.run?.includes('--check-pod'),
      );
      expect(smoke.run).toContain('npm run desktop:check');
      expect(smoke.if).toBeUndefined();
      expect(smoke['continue-on-error']).toBeUndefined();
    }
  });
});

describe('release checks', () => {
  it('checks all builds at the reviewed commit before tagging and publishing', () => {
    const yaml = createRequire(import.meta.url)('js-yaml');
    const { jobs } = yaml.load(
      readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'),
    );
    expect(jobs.verify).toMatchObject({
      needs: 'validate',
      uses: './.github/workflows/ci.yml',
      with: { ref: '${{ github.sha }}', live: true },
    });
    for (const job of ['build', 'build-windows', 'build-web']) {
      expect(jobs[job].needs).toContain('verify');
      expect(jobs[job].steps[0].with.ref).toBe('${{ github.sha }}');
      expect(jobs.publish.needs).toContain(job);
      expect(jobs[job].outputs.digest).toBe('${{ steps.assets.outputs.digest }}');
    }
    const mac = jobs.build.steps.map((step: { run?: string }) => step.run).join('\n');
    expect(mac).toContain('-c.forceCodeSigning=true');
    expect(mac).toContain('desktop:check-artifacts release --notarized --account --data');
    // What a release says of its deployment: the account service, who receives data, and where
    // crash reports go as which environment.
    const deployment = {
      KIT_ACCOUNT_API: '${{ vars.KIT_ACCOUNT_API }}',
      KIT_WEB_ORIGIN: '${{ vars.KIT_WEB_ORIGIN }}',
      KIT_DATA_RECEIVER: '${{ vars.KIT_DATA_RECEIVER }}',
      KIT_DATA_CONTACT: '${{ vars.KIT_DATA_CONTACT }}',
      KIT_DATA_POLICY: '${{ vars.KIT_DATA_POLICY }}',
      KIT_CRASH_REPORTS: '${{ vars.KIT_CRASH_REPORTS }}',
      KIT_CRASH_ENVIRONMENT: '${{ vars.KIT_CRASH_ENVIRONMENT }}',
    };
    expect(jobs.build.steps).toContainEqual(
      expect.objectContaining({
        run: expect.stringContaining('vp run desktop:build'),
        env: expect.objectContaining(deployment),
      }),
    );
    expect(jobs['build-windows'].steps).toContainEqual({
      run: 'npm run desktop:build',
      env: deployment,
    });
    const installers = jobs['build-windows'].steps.filter(
      (step: { run?: string }) => step.run === 'node scripts/package-desktop.ts windows-release',
    );
    expect(installers).toHaveLength(2);
    expect(installers[0]).toMatchObject({ if: "vars.WINDOWS_SIGNING != 'azure'" });
    expect(installers[0].env).toEqual({ WINDOWS_SIGNING: '${{ vars.WINDOWS_SIGNING }}' });
    expect(installers[1]).toMatchObject({
      if: "vars.WINDOWS_SIGNING == 'azure'",
      env: {
        WINDOWS_SIGNING: '${{ vars.WINDOWS_SIGNING }}',
        AZURE_CLIENT_SECRET: '${{ secrets.AZURE_CLIENT_SECRET }}',
      },
    });
    expect(jobs['build-windows'].steps).toContainEqual(
      expect.objectContaining({
        run: 'npm run desktop:check-artifacts -- release --windows-release --account --data',
        env: expect.objectContaining({ WINDOWS_SIGNING: '${{ vars.WINDOWS_SIGNING }}' }),
      }),
    );
    const web = jobs['build-web'];
    expect(web.permissions).toEqual({ contents: 'read' });
    expect(web.environment).toBeUndefined();
    expect(web.steps).toContainEqual({ run: 'vp run web:dist' });
    expect(web.steps).toContainEqual(
      expect.objectContaining({
        id: 'assets',
        run: 'node scripts/release-publish.ts release --digest web',
      }),
    );
    expect(web.steps.at(-1).with).toMatchObject({
      name: 'den-kit-release-web-${{ github.sha }}',
      path: 'release/*-web.zip\nrelease/*-web.zip.sha256\n',
    });
    expect(jobs.publish.env.WEB_DIGEST).toBe('${{ needs.build-web.outputs.digest }}');
    expect(jobs.publish.steps).toContainEqual(
      expect.objectContaining({
        with: expect.objectContaining({
          pattern: 'den-kit-release-*-${{ github.sha }}',
          'merge-multiple': true,
          path: 'release-assets',
        }),
      }),
    );
    const publish = jobs.publish.steps.map((step: { run?: string }) => step.run).join('\n');
    expect(publish).toMatch(
      /release-assets --verify[\s\S]+git tag [\s\S]+release-publish.ts release-assets/,
    );
  });

  it('gives Sentry the source maps of all three builds before publishing', () => {
    const yaml = createRequire(import.meta.url)('js-yaml');
    const workflow = (name: string) =>
      yaml.load(
        readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'),
      ).jobs;
    const jobs = workflow('release');
    const ci = workflow('ci');
    // Each build gathers the source maps of its own code, under a name the published files do not match.
    for (const [job, build, name, checked] of [
      ['build', '.desktop-build/app', 'mac', 'desktop-package'],
      ['build-windows', '.desktop-build/app', 'win', 'windows-installer'],
      ['build-web', 'dist-web', 'web', 'suites'],
    ] as const) {
      expect(jobs[job].steps).toContainEqual(
        expect.objectContaining({
          run: `node scripts/source-maps.ts ${build} source-maps/${name}`,
        }),
      );
      expect(jobs[job].steps).toContainEqual(
        expect.objectContaining({
          with: expect.objectContaining({
            name: `den-kit-source-maps-${name}-\${{ github.sha }}`,
            path: 'source-maps',
          }),
        }),
      );
      // CI gathers them from the same build, so that a pull request fails before a release would.
      expect(ci[checked].steps.map((step: { run?: string }) => step.run).join('\n')).toContain(
        `node scripts/source-maps.ts ${build} `,
      );
    }
    // One job holds the token that may upload them, and nothing is published until it has.
    const upload = jobs['source-maps'];
    expect(upload.needs).toEqual(expect.arrayContaining(['build', 'build-windows', 'build-web']));
    expect(upload.environment).toBe('release');
    expect(upload.permissions).toEqual({ contents: 'read' });
    // It installs the CLI without running any dependency's install script.
    expect(upload.steps.map((step: { run?: string }) => step.run)).toContain(
      'npm ci --ignore-scripts',
    );
    expect(upload.steps).toContainEqual(
      expect.objectContaining({
        with: {
          pattern: 'den-kit-source-maps-*-${{ github.sha }}',
          'merge-multiple': true,
          path: 'source-maps',
        },
      }),
    );
    expect(upload.steps.at(-1).env).toEqual({
      SENTRY_AUTH_TOKEN: '${{ secrets.SENTRY_AUTH_TOKEN }}',
      SENTRY_ORG: '${{ vars.SENTRY_ORG }}',
      SENTRY_PROJECT: '${{ vars.SENTRY_PROJECT }}',
      // The upload is all the CLI sends: not its own telemetry, and no check for a newer version.
      SENTRY_CLI_NO_TELEMETRY: '1',
      SENTRY_CLI_NO_UPDATE_CHECK: '1',
    });
    expect(jobs.publish.needs).toContain('source-maps');
    const withToken = Object.values<{ steps?: { env?: object }[] }>(jobs).flatMap(job =>
      (job.steps ?? []).filter(step =>
        JSON.stringify(step.env ?? {}).includes('SENTRY_AUTH_TOKEN'),
      ),
    );
    expect(withToken).toEqual([upload.steps.at(-1)]);
  });

  it('uploads no source map unless the release names the token, the organization and the project', () => {
    const { jobs } = createRequire(import.meta.url)('js-yaml').load(
      readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'),
    );
    const script: string = jobs['source-maps'].steps.at(-1).run;
    // The step's script as GitHub runs it, with a stand-in for Sentry's CLI that records how it is called.
    const dir = mkdtempSync(join(tmpdir(), 'den-kit-source-maps-step-'));
    roots.push(dir);
    const calls = join(dir, 'calls');
    const cli = '#!/bin/sh\necho "$@" >> "$CALLS"\n[ "$3" != "$REFUSED" ]\n';
    writeFileSync(join(dir, 'sentry'), cli, { mode: 0o755 });
    const run = (values: Record<string, string>) => {
      rmSync(calls, { force: true });
      const r = spawnSync('bash', ['-e', '-c', script], {
        env: { PATH: `${dir}:${process.env.PATH}`, CALLS: calls, ...values },
        encoding: 'utf8',
      });
      return {
        status: r.status,
        error: r.stderr,
        calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [],
      };
    };
    const all = { SENTRY_AUTH_TOKEN: 'token', SENTRY_ORG: 'org', SENTRY_PROJECT: 'project' };
    // One upload for each build, under the names the build jobs gather them by.
    expect(run(all)).toMatchObject({
      status: 0,
      calls: ['mac', 'win', 'web'].map(build => `sourcemap upload source-maps/${build}`),
    });
    // An upload that fails stops the step, so the job fails and nothing is published.
    expect(run({ ...all, REFUSED: 'source-maps/win' })).toMatchObject({
      status: 1,
      calls: ['mac', 'win'].map(build => `sourcemap upload source-maps/${build}`),
    });
    // Sentry's CLI would look for a missing organization or project itself.
    for (const name of Object.keys(all)) {
      const result = run({ ...all, [name]: '' });
      expect(result.status).not.toBe(0);
      expect(result.error).toContain(`${name}: is not set`);
      expect(result.calls).toEqual([]);
    }
  });

  it('runs code diagnostics and the AI delay scenario on both platforms for releases', () => {
    const yaml = createRequire(import.meta.url)('js-yaml');
    const ci = yaml.load(
      readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'),
    );
    expect(ci.on.workflow_call.inputs.live).toMatchObject({ type: 'boolean', required: true });
    expect(ci.on.workflow_dispatch.inputs.live).toMatchObject({ type: 'boolean', default: false });
    const mac = ci.jobs['desktop-package'].steps.find(
      (step: { if?: string }) => step.if === 'inputs.live',
    );
    expect(mac.run.trim().split('\n')).toEqual([
      'npm run desktop:check -- --real',
      'npm run desktop:check -- --real --delay',
    ]);
    expect(mac['continue-on-error']).toBeUndefined();
    const windows = ci.jobs['windows-installer'];
    expect(windows.env.KIT_DESKTOP_LIVE).toBe('${{ inputs.live }}');
    expect(windows.steps).toContainEqual(
      expect.objectContaining({ run: 'npm run desktop:check-update' }),
    );
  });

  it('accepts the reviewed release of a newer version', () => {
    expect(checkRelease(facts())).toBe('0.2.0');
    expect(checkRelease(facts({ tags: { 'v0.2.0': 'a'.repeat(40) } }))).toBe('0.2.0');
  });

  it.each([
    [{ sameTree: false }, 'differs from the reviewed PR head'],
    [{ branch: 'feature/x' }, 'release/vX.Y.Z'],
    [{ branch: 'release/v1.0.0-beta.1' }, 'plain release version'],
    [{ versions: { 'package.json': '0.1.9' } }, 'does not match'],
    [{ changelog: '## Unreleased\n' }, 'CHANGELOG.md'],
    [{ tags: { 'v0.2.0': 'c'.repeat(40) } }, 'different commit'],
    [{ tags: { 'v0.10.0': 'c'.repeat(40) } }, 'supersedes this release'],
  ] as const)('refuses %o', (overrides, message) => {
    expect(() => checkRelease(facts(overrides as Partial<ReleaseFacts>))).toThrow(message);
  });

  it('reads peeled annotated tags from ls-remote', () => {
    expect(
      tagsFromRemote(
        `${'1'.repeat(40)}\trefs/tags/v0.1.0\n${'2'.repeat(40)}\trefs/tags/v0.1.0^{}\n${'3'.repeat(40)}\trefs/tags/v0.2.0\n`,
      ),
    ).toEqual({ 'v0.1.0': '2'.repeat(40), 'v0.2.0': '3'.repeat(40) });
  });

  it('prepares the app version without touching anything else', () => {
    const root = mkdtempSync(join(tmpdir(), 'den-kit-release-'));
    roots.push(root);
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'den-kit', version: '0.1.0', dependencies: { vue: '3.5.43' } }),
    );
    writeFileSync(
      join(root, 'package-lock.json'),
      JSON.stringify({
        name: 'den-kit',
        version: '0.1.0',
        packages: {
          '': { name: 'den-kit', version: '0.1.0' },
          'node_modules/vue': { version: '3.5.43' },
        },
      }),
    );
    prepareVersion(root, '0.1.1');
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).toEqual({
      name: 'den-kit',
      version: '0.1.1',
      dependencies: { vue: '3.5.43' },
    });
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    expect([
      lock.version,
      lock.packages[''].version,
      lock.packages['node_modules/vue'].version,
    ]).toEqual(['0.1.1', '0.1.1', '3.5.43']);
    expect(() => prepareVersion(root, '1.0')).toThrow('plain release version');
    expect(parseVersion('01.2.3')).toBeUndefined();
  });
});

describe('release publication', () => {
  const files = ['den-kit-0.2.0-arm64.dmg', 'den-kit-0.2.0-arm64.zip', 'latest-mac.yml'].map(
    name => `assets/${name}`,
  );

  it('publishes only the packages, the web checksum and the update feeds', () => {
    expect(
      releaseFiles([
        'den-kit-0.2.0-arm64.zip',
        'den-kit-0.2.0-web.zip',
        'den-kit-0.2.0-web.zip.sha256',
        'helper.zip.sha256',
        'builder-debug.yml',
        'latest.yml',
        'den-kit-0.2.0-win-x64.exe',
        'den-kit-0.2.0-win-x64.exe.blockmap',
        'setup-helper.exe',
        'latest-mac.yml',
        'den-kit-0.2.0-arm64.zip.blockmap',
        'mac-arm64',
        'den-kit-0.2.0-x64.dmg',
      ]),
    ).toEqual([
      'den-kit-0.2.0-arm64.zip',
      'den-kit-0.2.0-arm64.zip.blockmap',
      'den-kit-0.2.0-web.zip',
      'den-kit-0.2.0-web.zip.sha256',
      'den-kit-0.2.0-win-x64.exe',
      'den-kit-0.2.0-win-x64.exe.blockmap',
      'den-kit-0.2.0-x64.dmg',
      'latest-mac.yml',
      'latest.yml',
    ]);
  });

  it('binds all verified builds to one complete release before tagging', () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-assets-'));
    roots.push(dir);
    const version = '0.2.0';
    const zip = 'den-kit-0.2.0-web.zip';
    const checksum = (body: string) =>
      `${createHash('sha256').update(body).digest('hex')}  ${zip}\n`;
    const names = [
      'latest-mac.yml',
      ...packageNames(version),
      'den-kit-0.2.0-x64.zip.blockmap',
      'den-kit-0.2.0-arm64.zip.blockmap',
      'latest.yml',
      'den-kit-0.2.0-win-x64.exe',
      'den-kit-0.2.0-win-x64.exe.blockmap',
      zip,
      zip + '.sha256',
    ];
    for (const name of names)
      writeFileSync(join(dir, name), name === zip + '.sha256' ? checksum(zip) : name);
    const mac = packageDigest(dir, version, 'mac').digest;
    const win = packageDigest(dir, version, 'win').digest;
    const web = packageDigest(dir, version, 'web').digest;
    const verify = () => verifiedAssets(dir, version, mac, win, web);
    expect(verify()).toEqual(names.sort().map(name => join(dir, name)));
    expect(() => verifiedAssets(dir, version, mac, undefined, web)).toThrow('verified build');
    expect(() => verifiedAssets(dir, version, mac, win)).toThrow('verified build');
    for (const name of names) {
      const bytes = readFileSync(join(dir, name));
      writeFileSync(join(dir, name), 'modified');
      expect(verify).toThrow('verified build');
      rmSync(join(dir, name));
      expect(verify).toThrow();
      writeFileSync(join(dir, name), bytes);
    }
    writeFileSync(join(dir, zip), 'modified');
    expect(() => packageDigest(dir, version, 'web')).toThrow('checksum');
    writeFileSync(join(dir, zip + '.sha256'), checksum('modified'));
    expect(verify).toThrow('verified build');
    writeFileSync(join(dir, zip), zip);
    writeFileSync(join(dir, zip + '.sha256'), checksum(zip));
    writeFileSync(join(dir, 'den-kit-0.1.0-win-x64.exe'), 'old');
    expect(verify).toThrow('Unexpected files');
  });

  it('creates a draft, attaches every file and then publishes', () => {
    expect(planPublish('v0.2.0', null, files)).toEqual([
      { kind: 'create' },
      { kind: 'upload', files },
      { kind: 'publish' },
    ]);
  });

  it('replaces all assets of an unfinished draft so the feed matches its zips', () => {
    expect(
      planPublish('v0.2.0', { isDraft: true, assets: ['den-kit-0.2.0-arm64.zip'] }, files),
    ).toEqual([{ kind: 'upload', files }, { kind: 'publish' }]);
  });

  it.each(['den-kit-0.1.0-win-x64.exe', 'setup-helper.exe', 'notes.txt'])(
    'stops before uploading when the draft has an unverified attachment named %s',
    extra => {
      const draft = { isDraft: true, assets: ['latest-mac.yml', extra] };
      expect(() => planPublish('v0.2.0', draft, files)).toThrow(
        `Unexpected assets on the v0.2.0 draft: ${extra}`,
      );
    },
  );

  it('requires the exact set of verified names on the draft after uploading', () => {
    const names = files.map(file => file.slice('assets/'.length)).reverse();
    const check = (assets: string[], isDraft = true) =>
      checkDraftAssets('v0.2.0', { isDraft, assets }, files, 'before-publish');
    expect(() => check(names)).not.toThrow();
    expect(() => check([...names, 'old.exe'])).toThrow('Unexpected assets');
    expect(() => check(names.slice(1))).toThrow('Missing assets');
    expect(() => check(names, false)).toThrow('no longer a draft');
  });

  it('leaves a complete published release alone and refuses to patch an incomplete one', () => {
    expect(
      planPublish(
        'v0.2.0',
        { isDraft: false, assets: files.map(file => file.slice('assets/'.length)) },
        files,
      ),
    ).toEqual([]);
    expect(() =>
      planPublish('v0.2.0', { isDraft: false, assets: ['den-kit-0.2.0-arm64.dmg'] }, files),
    ).toThrow('release a new version');
  });
});

describe('update feed', () => {
  it('reads both architectures from latest-mac.yml', () => {
    const text = `version: 0.2.0
files:
  - url: den-kit-0.2.0-arm64.zip
    sha512: abc+/=
    size: 123
  - url: den-kit-0.2.0-x64.zip
    sha512: 'def'
    size: 456
path: den-kit-0.2.0-arm64.zip
sha512: abc+/=
releaseDate: '2026-11-01T00:00:00.000Z'
`;
    expect(parseUpdateInfo(text)).toEqual({
      version: '0.2.0',
      files: [
        { url: 'den-kit-0.2.0-arm64.zip', sha512: 'abc+/=', size: 123 },
        { url: 'den-kit-0.2.0-x64.zip', sha512: 'def', size: 456 },
      ],
    });
    expect(packageNames('0.2.0')).toEqual([
      'den-kit-0.2.0-arm64.dmg',
      'den-kit-0.2.0-arm64.zip',
      'den-kit-0.2.0-x64.dmg',
      'den-kit-0.2.0-x64.zip',
    ]);
  });
});

describe('release pull request of a push to main', () => {
  const sha = 'a'.repeat(40);
  const repository = 'yuichkun/den-kit';
  type Changes = Partial<Omit<PullRequestSummary, 'head'>> & {
    head?: Partial<PullRequestSummary['head']>;
  };
  const pull = ({ head, ...changes }: Changes = {}): PullRequestSummary => ({
    number: 6,
    merged_at: '2026-10-17T07:00:00Z',
    merge_commit_sha: sha,
    base: { ref: 'main' },
    head: { ref: 'release/v0.1.0', sha: 'b'.repeat(40), repo: { full_name: repository }, ...head },
    ...changes,
  });

  it('finds the merged release pull request whose merge commit was pushed', () => {
    expect(releasePullRequest([pull()], sha, repository)).toEqual({
      number: 6,
      branch: 'release/v0.1.0',
      reviewed: 'b'.repeat(40),
    });
  });

  it('ignores other pull requests that merely contain the commit', () => {
    expect(
      releasePullRequest(
        [pull({ number: 7, merged_at: null, merge_commit_sha: null }), pull()],
        sha,
        repository,
      )?.number,
    ).toBe(6);
  });

  const ignored: [string, Changes][] = [
    ['an ordinary merge', { head: { ref: 'claude/feature' } }],
    ['a release branch from a fork', { head: { repo: { full_name: 'someone/den-kit' } } }],
    ['a pull request from a deleted fork', { head: { repo: null } }],
    ['a merge into another branch', { base: { ref: 'next' } }],
    ['a pull request merged as another commit', { merge_commit_sha: 'c'.repeat(40) }],
    ['an unmerged pull request', { merged_at: null }],
  ];
  it.each(ignored)('publishes nothing for %s', (_, changes) => {
    expect(releasePullRequest([pull(changes)], sha, repository)).toBeNull();
  });

  it.each([
    ['Merge pull request #328 from yuichkun/release/v0.10.0', 328],
    ['Merge pull request #7 from someone/den-kit', 7],
    ['Keep the last change when a browser page closes (#325)', null],
    ['Revert "Merge pull request #12 from yuichkun/feature"', null],
  ])('reads the pull request number in %j as %s', (subject, number) => {
    expect(mergedPullNumber(subject)).toBe(number);
  });
});
