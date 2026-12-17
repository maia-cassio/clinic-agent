import type { LanguageModelUsage } from 'ai';

/** USD per million tokens [input, output]. Only list prices we have from the provider; others come from the env. */
const KNOWN_PRICES: Record<string, [number, number]> = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};

export type Price = [inputPerMillion: number, outputPerMillion: number];

/**
 * The price for `model`: LLM_PRICE_INPUT_PER_M / LLM_PRICE_OUTPUT_PER_M win (to price a model we don't list, or to
 * show what a free tier would cost on the paid plan), then the known list. Null means "cost unknown".
 */
export function priceFor(model: string, env: Record<string, string | undefined> = process.env): Price | null {
  const input = env.LLM_PRICE_INPUT_PER_M;
  const output = env.LLM_PRICE_OUTPUT_PER_M;
  if (input && output && Number.isFinite(Number(input)) && Number.isFinite(Number(output))) {
    return [Number(input), Number(output)];
  }
  return KNOWN_PRICES[model] ?? null;
}

export function costUsd(usage: Pick<LanguageModelUsage, 'inputTokens' | 'outputTokens'>, price: Price | null) {
  if (!price) return null;
  return ((usage.inputTokens ?? 0) * price[0] + (usage.outputTokens ?? 0) * price[1]) / 1_000_000;
}
