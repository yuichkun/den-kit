// The answer a device keeps: whose answer is in force, and what changes with an answer given
// on the device, with a sign-in, with what the account has, and with a sign-out.
import { describe, expect, it } from 'vite-plus/test';
import { CONSENT_VERSION } from '../../../src/host/consent.ts';
import {
  accountHas,
  accountSays,
  allowsCrashes,
  answered,
  inForce,
  nothingKept,
  readKept,
  runBegins,
  signedIn,
  signedOut,
  stateOf,
  told,
  type Answer,
  type Kept,
} from '../../../consent/answers.ts';
import { id, ids } from './fakes.ts';

const env = () => ({ uuid: ids(), now: () => Date.UTC(2026, 11, 19) });
const yes: Answer = { usage: true, crashes: true, version: CONSENT_VERSION };
const no: Answer = { usage: false, crashes: false, version: CONSENT_VERSION };
/** A record written and read again is the same record. */
const reread = (kept: Kept) => expect(readKept(JSON.stringify(kept))).toEqual(kept);

describe('on a device where nobody is signed in', () => {
  it('asks until the person answers, and sends nothing until then', () => {
    expect(stateOf(nothingKept())).toEqual({ is: 'asking' });
    expect(inForce(nothingKept())).toBeNull();
  });

  it('gives usage data an install ID with the first yes', () => {
    const kept = answered(nothingKept(), { usage: true, crashes: false }, env());
    expect(stateOf(kept)).toEqual({
      is: 'answered',
      of: 'device',
      usage: { install: id(1) },
      crashes: false,
      untold: [],
    });
    expect(kept.install).toEqual({ id: id(1), began: 'first', month: '2026-12', runs: 0 });
    expect(kept.used).toEqual([id(1)]);
    reread(kept);
  });

  it('has no install ID while usage data is off', () => {
    const kept = answered(nothingKept(), { usage: false, crashes: true }, env());
    expect(stateOf(kept)).toMatchObject({ usage: null, crashes: true });
    expect(kept.install).toBeNull();
    expect(kept.used).toEqual([]);
    reread(kept);
  });

  it('has every install deleted when usage data is turned off, and starts with a new ID when it is turned on again', () => {
    const e = env();
    const on = answered(nothingKept(), yes, e);
    const off = answered(on, { usage: false, crashes: true }, e);
    expect(off.install).toBeNull();
    expect(off.forgetting).toEqual([id(1)]);
    expect(off.used).toEqual([]);
    const again = answered(off, yes, e);
    expect(again.install).toMatchObject({ id: id(2), began: 'settings', runs: 0 });
    expect(again.used).toEqual([id(2)]);
    expect(again.forgetting).toEqual([id(1)]);
    reread(again);
  });

  it('keeps the install when the answer changes without turning usage data off', () => {
    const e = env();
    const on = answered(nothingKept(), yes, e);
    expect(answered(on, { usage: true, crashes: false }, e).install).toBe(on.install);
  });

  it('says how the install began only in its first run, and counts its runs', () => {
    const on = { ...answered(nothingKept(), yes, env()), lost: { dropped: 3, invalid: 0, off: 1 } };
    const first = runBegins(on);
    expect(first.install).toMatchObject({ began: null, runs: 1 });
    expect(first.lost).toEqual({ dropped: 0, invalid: 0, off: 0 });
    expect(runBegins(first).install).toMatchObject({ began: null, runs: 2 });
  });
});

describe('with an account', () => {
  it('leaves the device answer in force until the account is known to have one', () => {
    const e = env();
    const kept = signedIn(answered(nothingKept(), yes, e));
    expect(stateOf(kept)).toMatchObject({ of: 'device', usage: { install: id(1) } });
    reread(kept);
  });

  it('makes the device answer the account answer when the account has none', () => {
    const e = env();
    const kept = accountSays(signedIn(answered(nothingKept(), yes, e)), null, e);
    expect(kept.account).toEqual({ is: 'unsent', answer: yes, updatedAt: null, fromDevice: true });
    expect(stateOf(kept)).toMatchObject({ of: 'account', usage: { install: id(1) }, untold: [] });
    // The install goes on: what it sent before is linked to the account with the rest.
    expect(kept.install).toMatchObject({ id: id(1), began: 'first' });
    expect(accountHas(kept, yes, 1).account).toEqual({
      is: 'read',
      answer: yes,
      updatedAt: 1,
      fromDevice: true,
    });
    reread(kept);
  });

  it('keeps asking when neither the account nor the device has an answer', () => {
    const kept = accountSays(signedIn(nothingKept()), null, env());
    expect(kept.account).toEqual({ is: 'unknown' });
    expect(stateOf(kept)).toEqual({ is: 'asking' });
  });

  it('follows an account that says yes, and has the person told what that turned on here', () => {
    const e = env();
    const device = answered(nothingKept(), { usage: false, crashes: true }, e);
    const kept = accountSays(signedIn(device), yes, e);
    expect(stateOf(kept)).toEqual({
      is: 'answered',
      of: 'account',
      usage: { install: id(1) },
      crashes: true,
      untold: ['usage'],
    });
    expect(kept.install).toMatchObject({ began: 'account' });
    expect(told(kept).untold).toEqual([]);
    reread(kept);
  });

  it('tells of everything the account turned on where the person had not answered', () => {
    const e = env();
    const kept = accountSays(signedIn(nothingKept()), yes, e);
    expect(stateOf(kept)).toMatchObject({ of: 'account', untold: ['usage', 'crashes'] });
    // Reading the same answer again does not forget what is still to be told.
    expect(accountSays(kept, yes, e).untold).toEqual(['usage', 'crashes']);
  });

  it('follows an account that says no: nothing is sent while the person is signed in, and what the device sent is deleted', () => {
    const e = env();
    const kept = accountSays(signedIn(answered(nothingKept(), yes, e)), no, e);
    expect(stateOf(kept)).toMatchObject({ of: 'account', usage: null, crashes: false, untold: [] });
    expect(kept.install).toBeNull();
    // The account's no is the person's: what the device sent under its own yes goes, as with a no given here.
    expect(kept.used).toEqual([]);
    expect(kept.forgetting).toEqual([id(1)]);
    reread(kept);
    // Reading the same answer again asks for nothing more.
    expect(accountSays(kept, no, e)).toMatchObject({ used: [], forgetting: [id(1)] });
  });

  it('has nothing deleted when the account allows usage data and turns only crash reports off', () => {
    const e = env();
    const kept = accountSays(
      signedIn(answered(nothingKept(), yes, e)),
      { ...yes, crashes: false },
      e,
    );
    expect(kept).toMatchObject({ install: { id: id(1) }, used: [id(1)], forgetting: [] });
    const again = accountSays(kept, yes, e);
    expect(stateOf(again)).toMatchObject({ crashes: true, untold: ['crashes'] });
    expect(stateOf(signedOut(again, e))).toMatchObject({
      of: 'device',
      usage: { install: id(2) },
      crashes: false,
    });
  });

  it('asks again when the account answered an earlier question', () => {
    const e = env();
    const older = { ...yes, version: CONSENT_VERSION - 1 };
    expect(stateOf(accountSays(signedIn(nothingKept()), older, e))).toEqual({ is: 'asking' });
  });

  it('gives the account an answer changed here, and ignores what the account had before it arrives', () => {
    const e = env();
    const before = accountSays(signedIn(nothingKept()), yes, e, 1);
    const kept = answered(before, { usage: false, crashes: true }, e);
    const mine = { usage: false, crashes: true, version: CONSENT_VERSION };
    expect(kept.account).toEqual({
      is: 'unsent',
      answer: mine,
      turnedOff: ['usage'],
      updatedAt: 1,
    });
    expect(kept.forgetting).toEqual([id(1)]);
    expect(accountSays(kept, yes, e, 1)).toBe(kept);
    // The service has an answer given earlier, not this one: this one is still to be sent.
    const pending = accountHas(kept, yes, 2);
    expect(pending.account).toEqual({
      is: 'unsent',
      answer: mine,
      turnedOff: ['usage'],
      updatedAt: 2,
    });
    expect(accountHas(pending, mine, 3).account).toEqual({
      is: 'read',
      answer: mine,
      updatedAt: 3,
    });
  });

  it('keeps both opt-outs when the devices turned off different kinds', () => {
    const e = env();
    const before = accountSays(signedIn(answered(nothingKept(), yes, e)), yes, e, 10);
    const here = answered(before, { usage: true, crashes: false }, e);
    const merged = accountSays(here, { ...yes, usage: false }, e, 11);
    expect(merged.account).toEqual({
      is: 'unsent',
      answer: no,
      turnedOff: ['crashes'],
      updatedAt: 11,
    });
    expect(merged.device).toEqual(no);
    expect(merged.forgetting).toEqual([id(1)]);
    expect(merged.install).toBeNull();
    reread(merged);
  });

  it('keeps a no read from the account while the local switch change was being saved', () => {
    const e = env();
    const before = accountSays(signedIn(nothingKept()), yes, e, 1);
    const there = accountSays(before, no, e, 2);
    const here = answered(there, { usage: true, crashes: false }, e, before);
    expect(here.account).toEqual({
      is: 'unsent',
      answer: no,
      turnedOff: ['crashes'],
      updatedAt: 2,
    });
    expect(here.install).toBeNull();
  });

  it('does not use an undated pending yes to override an account no', () => {
    const e = env();
    const saved = answered(signedIn(nothingKept()), yes, e);
    const kept = readKept(JSON.stringify({ ...saved, account: { is: 'unsent', answer: yes } }));
    expect(accountSays(kept, no, e, 1).account).toEqual({ is: 'read', answer: no, updatedAt: 1 });
  });

  it('reports a change being saved when the account session expires', () => {
    const e = env();
    const before = accountSays(signedIn(answered(nothingKept(), yes, e)), yes, e, 1);
    const here = answered(signedOut(before, e), no, e, before);
    expect(stateOf(here)).toMatchObject({
      of: 'device',
      usage: null,
      crashes: false,
      unconfirmed: true,
    });
    reread(here);
  });

  it('does not copy an account yes to an unanswered device when a session ends during a save', () => {
    const e = env();
    const before = accountSays(signedIn(nothingKept()), yes, e, 1);
    const here = answered(signedOut(before, e), { usage: true, crashes: false }, e, before);
    expect(stateOf(here)).toEqual({ is: 'asking', unconfirmed: true });
    expect(here.install).toBeNull();
    reread(here);
  });

  it('turns off in the device answer what is turned off while signed in, and turns nothing on there', () => {
    const e = env();
    const device = answered(nothingKept(), { usage: true, crashes: false }, e);
    const account = accountSays(signedIn(device), yes, e);
    const changed = answered(account, { usage: false, crashes: true }, e);
    expect(changed.device).toEqual({ usage: false, crashes: false, version: CONSENT_VERSION });
    const out = signedOut(changed, e);
    expect(stateOf(out)).toMatchObject({ of: 'device', usage: null, crashes: false });
  });

  it('asks again after a sign-out on a device that was never asked', () => {
    const e = env();
    const account = accountSays(signedIn(nothingKept()), yes, e);
    const changed = answered(account, { usage: true, crashes: false }, e);
    expect(changed.device).toBeNull();
    const out = signedOut(changed, e);
    expect(stateOf(out)).toEqual({ is: 'asking', unconfirmed: true });
    reread(out);
    expect(stateOf(told(out))).toEqual({ is: 'asking' });
  });

  it('takes the answer to its question as the answer of the device too', () => {
    const e = env();
    const kept = answered(accountSays(signedIn(nothingKept()), null, e), yes, e);
    expect(kept.device).toEqual(yes);
    expect(kept.account).toEqual({ is: 'unsent', answer: yes, updatedAt: null, fromDevice: true });
    expect(kept.install).toMatchObject({ began: 'first' });
  });

  it('goes on under a new install ID after a sign-out, so that nothing sent later is linked to the account', () => {
    const e = env();
    const account = accountSays(signedIn(answered(nothingKept(), yes, e)), yes, e);
    const out = signedOut(account, e);
    expect(out.account).toBeNull();
    expect(out.install).toEqual({ id: id(2), began: 'signout', month: '2026-12', runs: 0 });
    expect(out.used).toEqual([id(1), id(2)]);
    expect(stateOf(out)).toMatchObject({ of: 'device', usage: { install: id(2) } });
    // A sign-out seen twice changes nothing more.
    expect(signedOut(out, e)).toBe(out);
    reread(out);
  });
});

describe('crash reports', () => {
  it('are allowed only by the answer in force: the account’s while it has one, the device’s otherwise', () => {
    const e = env();
    expect(allowsCrashes(nothingKept())).toBe(false);
    const here = answered(nothingKept(), { usage: false, crashes: true }, e);
    expect(allowsCrashes(here)).toBe(true);
    expect(allowsCrashes(signedIn(here))).toBe(true);
    expect(allowsCrashes(accountSays(signedIn(here), no, e))).toBe(false);
    expect(allowsCrashes(accountSays(signedIn(nothingKept()), yes, e))).toBe(true);
    expect(allowsCrashes(signedOut(accountSays(signedIn(here), no, e), e))).toBe(false);
  });

  it('are not allowed by a record that cannot be read', () => {
    expect(allowsCrashes(readKept('{'))).toBe(false);
    expect(allowsCrashes(readKept(null))).toBe(false);
  });
});

describe('a kept record', () => {
  it('keeps a saved account no even when the device still has an earlier yes', () => {
    const kept = readKept(JSON.stringify({ device: yes, account: { is: 'read', answer: no } }));
    expect(stateOf(signedOut(kept, env()))).toMatchObject({
      of: 'device',
      usage: null,
      crashes: false,
    });
  });

  it('counts as no answer when it cannot be read', () => {
    expect(readKept(null)).toEqual(nothingKept());
    expect(readKept('{')).toEqual(nothingKept());
    expect(readKept('[]')).toEqual(nothingKept());
  });

  it('asks again, and still knows what to have deleted, when it does not hold together', () => {
    const on = answered(nothingKept(), yes, env());
    const broken = readKept(JSON.stringify({ ...on, install: null }));
    expect(stateOf(broken)).toEqual({ is: 'asking' });
    expect(broken.used).toEqual([id(1)]);
    const stray = readKept(JSON.stringify({ ...on, device: no }));
    expect(stateOf(stray)).toEqual({ is: 'asking' });
    expect(stray.install).toBeNull();
  });

  it('leaves out what is not an ID, a kind or a count', () => {
    const kept = readKept(
      JSON.stringify({
        device: { usage: 'yes', crashes: true, version: 1 },
        used: [id(1), 'x', 7],
        forgetting: 'all',
        untold: ['usage', 'other'],
        off: ['view.show', 3],
        lost: { dropped: -1, invalid: 2.5, off: 4 },
      }),
    );
    expect(kept).toEqual({
      ...nothingKept(),
      used: [id(1)],
      untold: ['usage'],
      off: ['view.show'],
      lost: { dropped: 0, invalid: 0, off: 4 },
    });
  });
});
