import { anthropic } from '@ai-sdk/anthropic';
import { google } from '@ai-sdk/google';
import { createMCPClient } from '@ai-sdk/mcp';
import { openai } from '@ai-sdk/openai';
import { createServer, type ScheduleProvider } from '@clinic-agent/mcp-server';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { convertToModelMessages, isStepCount, streamText, tool, type LanguageModel, type UIMessage } from 'ai';
import { z } from 'zod';
import { clinicToolApproval } from './approval.js';
import { env } from './env.js';
import { buildInstructions } from './prompt.js';

export function defaultModel(): LanguageModel {
  switch (env.provider) {
    case 'anthropic':
      return anthropic(env.model);
    case 'openai':
      return openai(env.model);
    case 'google':
      return google(env.model);
  }
}

/**
 * Connects to our MCP server over an in-memory MCP transport: same protocol and tools Claude Desktop
 * gets over stdio, without spawning a second process.
 */
export async function connectClinicTools(provider: ScheduleProvider) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer(provider).connect(serverTransport);
  const client = await createMCPClient({ transport: clientTransport });
  return { tools: await client.tools(), close: () => client.close() };
}

export const transferToHuman = tool({
  description:
    'Hands the conversation to the clinic staff. Use for medical questions, emergencies, requests for a human, or anything outside scheduling.',
  inputSchema: z.object({
    reason: z.enum(['medical_question', 'emergency', 'patient_request', 'out_of_scope']),
    summary: z.string().describe('One-sentence summary for the staff, in Portuguese'),
  }),
  // shortcut: only logs; a real handoff (queue/notification) comes with the WhatsApp channel in Milestone 3.
  execute: async ({ reason, summary }) => {
    console.info(`[handoff] ${reason}: ${summary}`);
    return { transferred: true };
  },
});

export interface AgentDeps {
  model: LanguageModel;
  clinicTools: Awaited<ReturnType<typeof connectClinicTools>>['tools'];
  now?: () => Date;
}

const MAX_STEPS = 8; // enough for identify -> find slots -> book in one turn, with room for a retry

export async function respond(deps: AgentDeps, messages: UIMessage[], abortSignal?: AbortSignal) {
  // Structured tool outputs (slots, patients, appointments) the approval guardrail can check against: those in the
  // UI history plus those produced in this request. Model messages only carry the text version of MCP results.
  // The history comes from the client, so this guards against model mistakes; the API still enforces availability.
  const observed: unknown[] = [messages];
  const clinicTools = { ...deps.clinicTools };
  for (const [name, t] of Object.entries(clinicTools)) {
    const execute = t.execute!;
    clinicTools[name] = {
      ...t,
      execute: async (...args: Parameters<typeof execute>) => {
        const output = await execute(...args);
        observed.push(output);
        return output;
      },
    } as typeof t;
  }

  return streamText({
    model: deps.model,
    instructions: buildInstructions({ now: deps.now?.() ?? new Date(), timeZone: env.timeZone, clinicName: env.clinicName }),
    messages: await convertToModelMessages(messages),
    tools: { ...clinicTools, transfer_to_human: transferToHuman },
    stopWhen: isStepCount(MAX_STEPS),
    toolApproval: ({ toolCall }) =>
      clinicToolApproval(toolCall.toolName, toolCall.input as Record<string, unknown>, observed, env.timeZone),
    providerOptions: { anthropic: { effort: 'medium' } },
    abortSignal,
  });
}
