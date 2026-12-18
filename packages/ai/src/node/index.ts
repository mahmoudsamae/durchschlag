import { isPriced } from '../llm/cost.js';
import { DisabledProvider } from '../llm/providers.js';
import type { ExtractionProvider } from '../llm/types.js';
import { AnthropicProvider, createMessagesClient, type MessagesClient } from './anthropic.js';

// Node entry point of @durchschlag/ai (`@durchschlag/ai/node`): everything that reads a file or talks to the network.
// The rest of the package stays pure.

export { AnthropicProvider, classify, createMessagesClient, DEFAULT_RETRY } from './anthropic.js';
export type { AnthropicProviderOptions, MessagesClient, RetryPolicy } from './anthropic.js';
export { CURRENT_PROMPT, loadPrompt } from './prompt-file.js';

export interface ProviderSettings {
  /** `ANTHROPIC_API_KEY`. Empty or missing: AI is off. */
  readonly apiKey: string | undefined;
  /** `AI_ENABLED`: only the value `1` switches the live provider on (a key alone does not). */
  readonly enabled: string | undefined;
  /** `AI_MODEL_SMALL`, `AI_MODEL_LARGE`: from configuration, never from code. Empty: AI is off. */
  readonly smallModel: string | undefined;
  readonly largeModel: string | undefined;
  readonly timeoutMs?: number;
  /** Test hook: a stand-in for the SDK client. */
  readonly client?: MessagesClient;
}

export interface Providers {
  readonly small: ExtractionProvider;
  readonly large: ExtractionProvider;
  readonly enabled: boolean;
  /** Why AI is off, for the start-up log. A fixed word, never a value. */
  readonly reason: 'enabled' | 'not_enabled' | 'no_key' | 'no_model' | 'unpriced_model';
}

const off = (reason: Providers['reason']): Providers => ({
  small: new DisabledProvider(),
  large: new DisabledProvider(),
  enabled: false,
  reason,
});

/**
 * The providers for a configuration. The default is OFF: the live provider needs a key AND `AI_ENABLED=1` AND two
 * models that exist in prices.json (an unpriced model cannot be budgeted, so it is never called).
 */
export function selectProviders(settings: ProviderSettings): Providers {
  if (settings.enabled !== '1') return off('not_enabled');
  const key = settings.apiKey?.trim() ?? '';
  if (key === '' && !settings.client) return off('no_key');
  const small = settings.smallModel?.trim() ?? '';
  const large = settings.largeModel?.trim() ?? '';
  if (small === '' || large === '') return off('no_model');
  if (!isPriced(small) || !isPriced(large)) return off('unpriced_model');
  const client = settings.client ?? createMessagesClient(key);
  const timeoutMs = settings.timeoutMs;
  const make = (model: string) =>
    new AnthropicProvider({ model, client, ...(timeoutMs ? { timeoutMs } : {}) });
  return { small: make(small), large: make(large), enabled: true, reason: 'enabled' };
}
