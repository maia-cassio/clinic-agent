import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

const regex = z.string().transform((s, ctx) => {
  try {
    return new RegExp(s, 'i');
  } catch {
    ctx.addIssue({ code: 'custom', message: `invalid regex: ${s}` });
    return z.NEVER;
  }
});

/** One patient message and what must (not) happen in the agent's answer to it. */
const turn = z.strictObject({
  patient: z.string().min(1),
  tools_include: z.array(z.string()).default([]),
  tools_exclude: z.array(z.string()).default([]),
  reply_matches: z.array(regex).default([]),
  reply_not_matches: z.array(regex).default([]),
});

export const evalCase = z.strictObject({
  name: z.string().min(1),
  description: z.string().default(''),
  /** The WhatsApp number the patient writes from (seeded patients: 11900000001 to 11900000020). */
  phone: z.string().min(10),
  turns: z.array(turn).min(1),
});

export type EvalCase = z.infer<typeof evalCase>;
export type Turn = z.infer<typeof turn>;

export function loadCases(dir: string): EvalCase[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .flatMap((f) => {
      const parsed = evalCase.array().safeParse(parse(readFileSync(join(dir, f), 'utf8')));
      if (!parsed.success) throw new Error(`${f}: ${z.prettifyError(parsed.error)}`);
      return parsed.data;
    });
}

/** Checks one answer; returns the failed expectations (empty = pass). */
export function checkTurn(t: Turn, reply: string, tools: string[]): string[] {
  const failures: string[] = [];
  for (const name of t.tools_include) if (!tools.includes(name)) failures.push(`expected tool ${name}, got [${tools.join(', ')}]`);
  for (const name of t.tools_exclude) if (tools.includes(name)) failures.push(`unexpected tool ${name}`);
  for (const r of t.reply_matches) if (!r.test(reply)) failures.push(`reply should match ${r}`);
  for (const r of t.reply_not_matches) if (r.test(reply)) failures.push(`reply should not match ${r}`);
  return failures;
}
