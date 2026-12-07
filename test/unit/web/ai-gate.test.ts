import { describe, expect, it } from 'vite-plus/test';
import { Gate, codeHash, parseAccess } from '../../../web/ai-gate.ts';
import { newCode } from '../../../web/ai-codes.ts';

const access = (over: Record<string, unknown> = {}, limits: Record<string, number> = {}) =>
  parseAccess(
    JSON.stringify({
      open: true,
      limits: { requests: 2, tokens: 1000, totalTokens: 1500, turns: 4, ...limits },
      codes: { [codeHash('AAAA-AAAA')]: '001', [codeHash('BBBB-BBBB')]: '002' },
      ...over,
    }),
  );

describe('the access file', () => {
  it('is refused without every limit, so nothing runs unlimited', () => {
    for (const missing of ['requests', 'tokens', 'totalTokens', 'turns'])
      expect(() =>
        parseAccess(
          JSON.stringify({
            open: true,
            limits: { requests: 1, tokens: 1, totalTokens: 1, turns: 1, [missing]: undefined },
          }),
        ),
      ).toThrow(missing);
    expect(() => parseAccess(JSON.stringify({ open: true }))).toThrow('requests');
  });
  it('lists codes by hash only, and is closed unless it says open', () => {
    const limits = { requests: 1, tokens: 1, totalTokens: 1, turns: 1 };
    expect(() => parseAccess(JSON.stringify({ limits, codes: { 'AAAA-AAAA': 'x' } }))).toThrow(
      'hash',
    );
    expect(new Gate(parseAccess(JSON.stringify({ limits }))).isOpen()).toBe(false);
  });
});

describe('the gate', () => {
  it('admits a code however it was typed, and nothing else', () => {
    const gate = new Gate(access());
    expect(gate.admit(' aaaa-aaaa ')?.label).toBe('001');
    expect(gate.admit('CCCC-CCCC')).toBeNull();
    expect(gate.admit('')).toBeNull();
    // The name a person goes by gives no code away.
    expect(gate.admit('AAAA-AAAA')!.id).not.toContain('AAAA');
  });
  it('makes codes nobody can guess', () => {
    const codes = new Set(Array.from({ length: 200 }, newCode));
    expect(codes.size).toBe(200);
    for (const code of codes)
      expect(code).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
  });
  it('runs one request at a time for a code, and counts each against its limit', () => {
    const gate = new Gate(access());
    const a = gate.admit('AAAA-AAAA')!.id;
    const b = gate.admit('BBBB-BBBB')!.id;
    expect(gate.begin(a, 'r1')).toBeNull();
    expect(gate.begin(a, 'r2')).toBe('busy');
    expect(gate.begin(b, 'r1')).toBeNull();
    gate.end(a, 'r1');
    expect(gate.begin(a, 'r2')).toBeNull();
    gate.end(a, 'r2');
    expect(gate.begin(a, 'r3')).toBe('limit');
    expect(gate.usedPercent(a)).toBe(100);
    expect(gate.usedPercent(b)).toBe(50);
  });
  it('counts tokens once, per conversation, and stops a code or everyone at the limit', () => {
    const gate = new Gate(access({}, { requests: 100 }));
    const a = gate.admit('AAAA-AAAA')!.id;
    const b = gate.admit('BBBB-BBBB')!.id;
    gate.begin(a, 'r1');
    // An older conversation: its first count adds only the latest call.
    expect(gate.usage(a, 'r1', '', 5000, 300)).toBe(true);
    expect(gate.usage(a, 'r1', '', 5000, 300)).toBe(true);
    expect(gate.usage(a, 'r1', '', 5400, 400)).toBe(true);
    // A sub-agent's conversation counts too.
    expect(gate.usage(a, 'r1', 'agent-1', 200, 200)).toBe(true);
    expect(gate.state().people[a]!.tokens).toBe(900);
    expect(gate.usage(a, 'r1', '', 5500, 100)).toBe(false);
    gate.end(a, 'r1');
    expect(gate.begin(a, 'r2')).toBe('limit');
    // Everyone together: 1000 used of 1500.
    expect(gate.begin(b, 'r1')).toBeNull();
    expect(gate.usage(b, 'r1', '', 400, 400)).toBe(true);
    expect(gate.usage(b, 'r1', '', 500, 100)).toBe(false);
    gate.end(b, 'r1');
    expect(gate.begin(b, 'r2')).toBe('limit');
  });
  it('runs only so many requests at once for everyone, by the access file as it is now', () => {
    const gate = new Gate(access({}, { turns: 1 }));
    const a = gate.admit('AAAA-AAAA')!.id;
    const b = gate.admit('BBBB-BBBB')!.id;
    expect(gate.begin(a, 'r1')).toBeNull();
    expect(gate.begin(b, 'r1')).toBe('busy');
    gate.setAccess(access({}, { turns: 2 }));
    expect(gate.begin(b, 'r1')).toBeNull();
    // A refused request is not counted against the code.
    expect(gate.state().people[b]!.requests).toBe(1);
  });
  it('lets the last request a code may make run to its end', () => {
    const gate = new Gate(access({}, { requests: 1 }));
    const a = gate.admit('AAAA-AAAA')!.id;
    expect(gate.begin(a, 'r1')).toBeNull();
    expect(gate.usage(a, 'r1', '', 100, 100)).toBe(true);
    gate.end(a, 'r1');
    expect(gate.begin(a, 'r2')).toBe('limit');
  });
  it('closes by the file and by the clock', () => {
    const gate = new Gate(access({ closes: '2026-01-01T00:00:00Z' }));
    const a = gate.admit('AAAA-AAAA')!.id;
    expect(gate.begin(a, 'r1', Date.parse('2025-12-31T23:59:00Z'))).toBeNull();
    gate.end(a, 'r1');
    expect(gate.begin(a, 'r2', Date.parse('2026-01-01T00:00:01Z'))).toBe('closed');
    gate.setAccess(access({ open: false }));
    expect(gate.begin(a, 'r2')).toBe('closed');
    gate.setAccess(access({ codes: {} }));
    expect(gate.admitted(a)).toBe(false);
  });
  it('keeps counts and conversations across a restart', () => {
    const first = new Gate(access());
    const a = first.admit('AAAA-AAAA')!.id;
    first.begin(a, 'r1');
    first.usage(a, 'r1', '', 700, 700);
    first.own(a, 'thread-1');
    const second = new Gate(access(), JSON.parse(JSON.stringify(first.state())));
    expect(second.owns(a, 'thread-1')).toBe(true);
    expect(second.owns(second.admit('BBBB-BBBB')!.id, 'thread-1')).toBe(false);
    expect(second.begin(a, 'r2')).toBeNull();
    expect(second.usage(a, 'r2', '', 400, 400)).toBe(false);
  });
});
