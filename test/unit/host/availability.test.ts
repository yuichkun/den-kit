// The table of what den-kit can do where it runs (src/host/availability.ts): what a feature's needs give,
// and what stands in the feature's place when one is not met.
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';
import {
  EVERYONE_HAS,
  availability,
  type Availability,
  type Environment,
} from '../../../src/host/availability.ts';
import type { AI, Host, PodFactory, ScreenCapture } from '../../../src/host/index.ts';
import { absent } from '../../../src/host/part.ts';

const says = { reason: 'Not in this host.', fix: 'Use another one.' };

/** A host with none of the parts a host may lack, apart from `parts`. */
const host = (parts: Partial<Host> = {}): Host =>
  ({
    ai: absent(),
    account: absent(),
    workspace: absent(),
    sandbox: absent(),
    fetch: absent(),
    audio: absent(),
    consent: absent(),
    openedFiles: absent(),
    lifecycle: absent(),
    video: absent(),
    picture: absent(),
    ...parts,
  }) as Host;

/** Where den-kit runs: `host`, in a browser that can do everything, with an account that has nothing more. */
const where = (host: Host | null, more: Partial<Environment> = {}): Environment => ({
  host,
  browser: { videoFile: 'yes', elementCapture: true },
  account: [],
  ...more,
});

describe('a feature whose needs are met', () => {
  it('comes with what each need gives, under the name of the need', () => {
    const workspace: PodFactory = { kind: 'fake', create: async () => ({}) as never };
    expect(availability('codeTools', where(host({ workspace })))).toEqual({
      is: 'available',
      workspace,
    });
  });

  it('reads a need that is a part of another part', () => {
    const screenCapture = { source: 'shell' } as ScreenCapture;
    const ai = { screenCapture, access: absent() } as AI;
    const env = where(host({ ai }));
    expect(availability('screenForAI', env)).toEqual({ is: 'available', screenCapture });
    expect(availability('ai', env)).toEqual({ is: 'available', ai });
    expect(availability('aiConnections', env)).toEqual({ is: 'absent' });
  });
});

describe('a feature with a need that is not met', () => {
  it('is unavailable with what the host says', () => {
    const env = where(host({ ai: absent(says), workspace: absent(says) }));
    expect(availability('ai', env)).toEqual({ is: 'unavailable', says });
    expect(availability('codeTools', env)).toEqual({ is: 'unavailable', says });
  });

  it("is unavailable with den-kit's own words where the host says nothing and den-kit shows why", () => {
    for (const env of [where(host()), where(null)]) {
      expect(availability('screenForAI', env)).toEqual({
        is: 'unavailable',
        says: { reason: 'den-kit cannot take pictures of its screen here.' },
      });
      expect(availability('importFromUrl', env)).toEqual({
        is: 'unavailable',
        says: { reason: 'den-kit cannot fetch files here.' },
      });
      expect(availability('codeTools', env).is).toBe('unavailable');
      expect(availability('codeParts', env).is).toBe('unavailable');
    }
  });

  it('is absent where nothing is said and den-kit shows nothing in its place', () => {
    for (const env of [where(host()), where(null)])
      for (const feature of [
        'ai',
        'aiConnections',
        'account',
        'feedback',
        'feedbackPicture',
        'soundInHost',
        'openFromSystem',
        'app',
      ] as const)
        expect(availability(feature, env)).toEqual({ is: 'absent' });
  });

  it('says what the screen capture of the AI says about lacking it', () => {
    const ai = { screenCapture: absent(says), access: absent() } as AI;
    expect(availability('screenForAI', where(host({ ai })))).toEqual({
      is: 'unavailable',
      says,
    });
  });
});

describe('recording', () => {
  const video = { start: async () => ({ is: 'declined' as const }) };

  it('makes a video where the host gives one of the page and the browser can make the file', () => {
    expect(availability('recordWindow', where(host({ video })))).toEqual({
      is: 'available',
      pageVideo: video,
      videoFile: true,
    });
    expect(availability('recordUI', where(host({ video }))).is).toBe('available');
  });

  it('says what is missing: the host’s video, the encoders, or a video of one element', () => {
    const says = (feature: 'recordWindow' | 'recordUI', env: Environment) => {
      const can = availability(feature, env);
      return can.is === 'unavailable' ? can.says.reason : null;
    };
    expect(says('recordWindow', where(host()))).toBe('den-kit cannot record its screen here.');
    const no = { videoFile: 'no', elementCapture: true } as const;
    expect(says('recordWindow', where(host({ video }), { browser: no }))).toBe(
      'This computer cannot make MP4 video.',
    );
    const unknown = { videoFile: 'unknown', elementCapture: true } as const;
    expect(says('recordUI', where(host({ video }), { browser: unknown }))).toBe(
      'Checking what this computer can record…',
    );
    const failed = { videoFile: 'failed', elementCapture: true } as const;
    expect(says('recordWindow', where(host({ video }), { browser: failed }))).toMatch(
      /could not check video recording.*audio.*try again/i,
    );
    const whole = { videoFile: 'yes', elementCapture: false } as const;
    expect(says('recordWindow', where(host({ video }), { browser: whole }))).toBeNull();
    expect(says('recordUI', where(host({ video }), { browser: whole }))).toBe(
      'Update your browser to record the UI alone.',
    );
  });

  it('leaves the mark off only for an account that may', () => {
    expect(availability('recordUnmarked', where(null))).toEqual({
      is: 'unavailable',
      says: { reason: 'Unlimited' },
    });
    expect(availability('recordUnmarked', where(null, { account: EVERYONE_HAS }))).toEqual({
      is: 'available',
      unmarkedVideo: true,
    });
  });
});

it('leaves the badge off a shared work only for an account that may', () => {
  expect(availability('shareUnbadged', where(null))).toEqual({
    is: 'unavailable',
    says: { reason: 'Unlimited' },
  });
  expect(availability('shareUnbadged', where(null, { account: EVERYONE_HAS }))).toEqual({
    is: 'available',
    unbadgedShare: true,
  });
});

it('can be absent only when one of its needs can go unmet with nothing said', () => {
  expectTypeOf<Availability<'ai'>['is']>().toEqualTypeOf<'available' | 'unavailable' | 'absent'>();
  expectTypeOf<Availability<'codeTools'>['is']>().toEqualTypeOf<'available' | 'unavailable'>();
  expectTypeOf<Availability<'screenForAI'>['is']>().toEqualTypeOf<'available' | 'unavailable'>();
});
