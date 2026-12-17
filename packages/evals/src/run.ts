import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connectClinicTools, defaultModel } from '@clinic-agent/agent/agent';
import { SimulatorChannel } from '@clinic-agent/agent/channels';
import { createMemoryConversationStore, type TurnRecord } from '@clinic-agent/agent/conversations';
import { env } from '@clinic-agent/agent/env';
import { handleWhatsAppMessage } from '@clinic-agent/agent/whatsapp';
import { HttpScheduleProvider } from '@clinic-agent/mcp-server';
import { checkTurn, loadCases, type EvalCase } from './cases.js';

/**
 * Runs the YAML cases against the real model and the clinic API (seeded), through the same WhatsApp turn handler
 * production uses. Assertions are deterministic (tools called, reply patterns): no LLM judge.
 * Note: cases that book or cancel change the database, so reseed before running them again.
 */
const minPassRate = Number(process.env.EVAL_MIN_PASS_RATE ?? 0.8);
const pauseMs = Number(process.env.EVAL_PAUSE_MS ?? 2000); // stay under free-tier requests per minute
const only = process.argv[2];

const clinic = await connectClinicTools(new HttpScheduleProvider(env.clinicApiUrl));
const model = defaultModel();
const cases = loadCases(fileURLToPath(new URL('../cases', import.meta.url))).filter((c) => !only || c.name.includes(only));

type Result = { name: string; failures: string[]; costUsd: number | null; seconds: number };

async function runCase(c: EvalCase): Promise<Result> {
  const started = Date.now();
  const channel = new SimulatorChannel();
  const turns: TurnRecord[] = [];
  const store = { ...createMemoryConversationStore(), recordTurn: async (t: TurnRecord) => void turns.push(t) };
  const deps = { model, clinicTools: clinic.tools, approvalSecret: 'eval', channel, store };
  const failures: string[] = [];

  for (const [i, t] of c.turns.entries()) {
    const before = channel.thread(c.phone).length;
    channel.received(c.phone, t.patient);
    await handleWhatsAppMessage(deps, { from: c.phone, text: t.patient });
    const reply = channel
      .thread(c.phone)
      .slice(before + 1)
      .map((m) => m.text)
      .join('\n');
    const last = turns.at(-1);
    if (!last || last.error) failures.push(`turn ${i + 1}: the agent failed to answer`);
    failures.push(...checkTurn(t, reply, last?.tools ?? []).map((f) => `turn ${i + 1}: ${f}`));
    if (failures.length) {
      failures.push(`turn ${i + 1} reply: ${JSON.stringify(reply.slice(0, 300))}`);
      break;
    }
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  const priced = turns.every((t) => t.costUsd !== null);
  return {
    name: c.name,
    failures,
    costUsd: priced ? turns.reduce((s, t) => s + (t.costUsd ?? 0), 0) : null,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

const results: Result[] = [];
for (const c of cases) {
  const r = await runCase(c);
  results.push(r);
  console.log(`${r.failures.length ? 'FAIL' : 'pass'}  ${r.name} (${r.seconds}s)`);
  for (const f of r.failures) console.log(`      ${f}`);
}
await clinic.close();

const passed = results.filter((r) => r.failures.length === 0).length;
const rate = results.length ? passed / results.length : 0;
const model_ = typeof model === 'string' ? model : model.modelId;
console.log(`\n${passed}/${results.length} passed (${Math.round(rate * 100)}%), model ${model_}, minimum ${Math.round(minPassRate * 100)}%`);

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = results.map(
    (r) => `| ${r.failures.length ? '❌' : '✅'} | ${r.name} | ${r.seconds}s | ${r.failures.join('<br>').replaceAll('|', '\\|') || ''} |`,
  );
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [`### Agent evals: ${passed}/${results.length} passed (${model_})`, '', '| | Case | Time | Failures |', '|---|---|---|---|', ...rows, ''].join('\n'),
  );
}
// LLM answers vary between runs, so the gate is a pass rate, not "all green".
process.exit(rate >= minPassRate ? 0 : 1);
