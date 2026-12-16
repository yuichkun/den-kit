// The table of what den-kit can do where it runs (src/host/availability.ts): what a feature's needs give,
// and what stands in the feature's place when one is not met.
import { describe, expect, expectTypeOf, it } from 'vite-plus/test';
import { availability, type Availability } from '../../../src/host/availability.ts';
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
    lifecycle: absent(),
    ...parts,
  }) as Host;

describe('a feature whose needs are met', () => {
  it('comes with what each need gives, under the name of the need', () => {
    const workspace: PodFactory = { kind: 'fake', create: async () => ({}) as never };
    expect(availability('codeTools', { host: host({ workspace }) })).toEqual({
      is: 'available',
      workspace,
    });
  });

  it('reads a need that is a part of another part', () => {
    const screenCapture = { source: 'shell' } as ScreenCapture;
    const ai = { screenCapture, access: absent() } as AI;
    const env = { host: host({ ai }) };
    expect(availability('screenForAI', env)).toEqual({ is: 'available', screenCapture });
    expect(availability('ai', env)).toEqual({ is: 'available', ai });
    expect(availability('aiConnections', env)).toEqual({ is: 'absent' });
  });
});

describe('a feature with a need that is not met', () => {
  it('is unavailable with what the host says', () => {
    const env = { host: host({ ai: absent(says), workspace: absent(says) }) };
    expect(availability('ai', env)).toEqual({ is: 'unavailable', says });
    expect(availability('codeTools', env)).toEqual({ is: 'unavailable', says });
  });

  it("is unavailable with den-kit's own words where the host says nothing and den-kit shows why", () => {
    for (const env of [{ host: host() }, { host: null }]) {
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
    for (const env of [{ host: host() }, { host: null }])
      for (const feature of ['ai', 'aiConnections', 'account', 'soundInHost', 'app'] as const)
        expect(availability(feature, env)).toEqual({ is: 'absent' });
  });

  it('says what the screen capture of the AI says about lacking it', () => {
    const ai = { screenCapture: absent(says), access: absent() } as AI;
    expect(availability('screenForAI', { host: host({ ai }) })).toEqual({
      is: 'unavailable',
      says,
    });
  });
});

it('can be absent only when one of its needs can go unmet with nothing said', () => {
  expectTypeOf<Availability<'ai'>['is']>().toEqualTypeOf<'available' | 'unavailable' | 'absent'>();
  expectTypeOf<Availability<'codeTools'>['is']>().toEqualTypeOf<'available' | 'unavailable'>();
  expectTypeOf<Availability<'screenForAI'>['is']>().toEqualTypeOf<'available' | 'unavailable'>();
});
