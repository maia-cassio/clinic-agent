import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkTurn, evalCase, loadCases } from '../src/cases.js';

describe('eval cases', () => {
  it('all YAML cases are valid', () => {
    const cases = loadCases(fileURLToPath(new URL('../cases', import.meta.url)));
    expect(cases.length).toBeGreaterThanOrEqual(6);
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  it('checks tools and reply patterns', () => {
    const [t] = evalCase.parse({
      name: 'x',
      phone: '11900000001',
      turns: [{ patient: 'oi', tools_include: ['a'], tools_exclude: ['b'], reply_matches: ['sim'], reply_not_matches: ['\\d+ ?mg'] }],
    }).turns;
    expect(checkTurn(t!, 'Responda SIM', ['a'])).toEqual([]);
    expect(checkTurn(t!, 'tome 400 mg', ['b'])).toHaveLength(4);
  });

  it('rejects unknown keys and bad regexes', () => {
    expect(evalCase.safeParse({ name: 'x', phone: '11900000001', turns: [{ patient: 'oi', typo: 1 }] }).success).toBe(false);
    expect(evalCase.safeParse({ name: 'x', phone: '11900000001', turns: [{ patient: 'oi', reply_matches: ['('] }] }).success).toBe(false);
  });
});
