// Publishes the verified desktop and web packages as a GitHub Release. Safe to re-run: a draft is completed, a published
// release is only verified. Assets go to a draft first because published releases are immutable.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { MAC_ARCHES } from './mac-arch.ts';

export interface ExistingRelease {
  isDraft: boolean;
  assets: string[];
}
export type PublishStep =
  | { kind: 'create' }
  | { kind: 'upload'; files: string[] }
  | { kind: 'publish' };

export function webZipName(version: string) {
  return `den-kit-${version}-web.zip`;
}

export function webChecksum(name: string, bytes: Uint8Array) {
  return `${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`;
}

export function releaseFiles(names: string[]): string[] {
  return names
    .filter(
      name =>
        /\.(dmg|zip|blockmap)$/.test(name) ||
        /^den-kit-\d+\.\d+\.\d+-web\.zip\.sha256$/.test(name) ||
        name === 'latest-mac.yml' ||
        name === 'latest.yml' ||
        /^den-kit-\d+\.\d+\.\d+-win-x64\.exe$/.test(name),
    )
    .sort();
}

// Verify exactly what each read-only job checked before the publishing job creates a tag.
export function packageDigest(dir: string, version: string, platform: 'mac' | 'win' | 'web') {
  const prefix = `den-kit-${version}-`;
  const names: string[] = [];
  const digest = createHash('sha512');
  function include(name: string) {
    const bytes = readFileSync(join(dir, name));
    if (!bytes.length) throw new Error(`${name} is empty.`);
    names.push(name);
    digest.update(name).update(createHash('sha512').update(bytes).digest());
    return bytes;
  }
  if (platform === 'web') {
    const name = webZipName(version);
    const expected = webChecksum(name, include(name));
    if (include(name + '.sha256').toString() !== expected)
      throw new Error(`The checksum for ${name} does not match the verified build.`);
  } else if (platform === 'win') {
    include('latest.yml');
    include(prefix + 'win-x64.exe');
    include(prefix + 'win-x64.exe.blockmap');
  } else {
    include('latest-mac.yml');
    for (const arch of MAC_ARCHES)
      for (const suffix of ['.dmg', '.zip', '.zip.blockmap']) include(prefix + arch + suffix);
  }
  return { digest: digest.digest('hex'), names };
}

export function verifiedAssets(
  dir: string,
  version: string,
  mac?: string,
  win?: string,
  web?: string,
) {
  const macAssets = packageDigest(dir, version, 'mac');
  const windowsAssets = packageDigest(dir, version, 'win');
  const webAssets = packageDigest(dir, version, 'web');
  if (macAssets.digest !== mac || windowsAssets.digest !== win || webAssets.digest !== web)
    throw new Error('Release assets differ from the verified build outputs.');
  const expected = [...macAssets.names, ...windowsAssets.names, ...webAssets.names].sort();
  const files = releaseFiles(readdirSync(dir));
  if (files.length !== expected.length || files.some((file, index) => file !== expected[index]))
    throw new Error('Unexpected files in the release assets.');
  return files.map(name => join(dir, name));
}

// --clobber replaces matching names only. A partial draft can be resumed, but
// every attachment must belong to the verified build before it becomes public.
export function checkDraftAssets(
  tag: string,
  draft: ExistingRelease,
  files: string[],
  stage: 'before-upload' | 'before-publish',
) {
  if (!draft.isDraft) throw new Error(`${tag} is no longer a draft.`);
  const expected = new Set(files.map(file => basename(file)));
  const unexpected = draft.assets.filter(name => !expected.has(name));
  if (unexpected.length)
    throw new Error(
      `Unexpected assets on the ${tag} draft: ${unexpected.join(', ')}. Review the draft before retrying.`,
    );
  if (stage === 'before-publish') {
    const missing = [...expected].filter(name => !draft.assets.includes(name));
    if (missing.length)
      throw new Error(`Missing assets on the ${tag} draft: ${missing.join(', ')}.`);
  }
}

export function planPublish(
  tag: string,
  existing: ExistingRelease | null,
  files: string[],
): PublishStep[] {
  if (!existing) return [{ kind: 'create' }, { kind: 'upload', files }, { kind: 'publish' }];
  if (existing.isDraft) {
    checkDraftAssets(tag, existing, files, 'before-upload');
    // Replace every asset: an earlier attempt may have uploaded packages from a different build, and
    // the update feeds must describe the packages beside them.
    return [{ kind: 'upload', files }, { kind: 'publish' }];
  }
  const missing = files.map(file => basename(file)).filter(name => !existing.assets.includes(name));
  if (missing.length)
    throw new Error(
      `${tag} is already published without ${missing.join(', ')}. Published releases cannot be changed; release a new version.`,
    );
  return [];
}

function main() {
  const dir = process.argv[2];
  const {
    VERSION = '',
    PR = '',
    MAC_DIGEST,
    WINDOWS_DIGEST,
    WEB_DIGEST,
    GITHUB_OUTPUT,
  } = process.env;
  if (process.argv[3] === '--digest') {
    const platform = process.argv[4];
    if (!dir || (platform !== 'win' && platform !== 'mac' && platform !== 'web'))
      throw Error('Choose mac, win or web.');
    const { version } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    );
    const { digest } = packageDigest(dir, version, platform);
    if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `digest=${digest}\n`);
    console.log(digest);
    return;
  }
  if (!dir || !/^\d+\.\d+\.\d+$/.test(VERSION))
    throw Error('A version and assets directory are required.');
  const files = verifiedAssets(dir, VERSION, MAC_DIGEST, WINDOWS_DIGEST, WEB_DIGEST);
  if (process.argv[3] === '--verify') return;
  if (process.argv[3] || !/^\d+$/.test(PR)) throw Error('Expected a release pull request number.');
  const tag = `v${VERSION}`;
  const gh = (...args: string[]) =>
    execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  // The release pull request's title and description become the release title and notes. They are read as data.
  const { title, body } = JSON.parse(gh('pr', 'view', PR, '--json', 'title,body')) as {
    title: string;
    body: string;
  };
  const readRelease = (): ExistingRelease => {
    const found = JSON.parse(gh('release', 'view', tag, '--json', 'isDraft,assets')) as {
      isDraft: boolean;
      assets: { name: string }[];
    };
    return { isDraft: found.isDraft, assets: found.assets.map(asset => asset.name) };
  };
  let existing: ExistingRelease | null = null;
  try {
    existing = readRelease();
  } catch {
    existing = null;
  }
  for (const step of planPublish(tag, existing, files)) {
    if (step.kind === 'create') {
      const notes = join(mkdtempSync(join(tmpdir(), 'den-kit-release-')), 'notes.md');
      writeFileSync(notes, `${body.trim() || `See CHANGELOG.md for ${tag}.`}\n`);
      gh(
        'release',
        'create',
        tag,
        '--draft',
        '--verify-tag',
        '--title',
        title.trim() || tag,
        '--notes-file',
        notes,
      );
    }
    if (step.kind === 'upload') gh('release', 'upload', tag, ...step.files, '--clobber');
    if (step.kind === 'publish') {
      checkDraftAssets(tag, readRelease(), files, 'before-publish');
      gh('release', 'edit', tag, '--draft=false', '--latest');
    }
  }
  console.log(`${tag} is published with ${files.length} files.`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
