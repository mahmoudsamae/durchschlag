import { sha256 } from './prompt.js';
import {
  type ExtractionProvider,
  NO_USAGE,
  type ProviderInput,
  type ProviderOptions,
  type ProviderOutcome,
  type Usage,
} from './types.js';

// The two providers that never touch a network (ADR-0015).
//
//  - DisabledProvider: the default whenever there is no key or AI_ENABLED is not 1. It answers "not available"; the
//    pipeline then leaves the document to a person (Tier 4).
//  - RecordedProvider: replays stored answers, keyed by sha256(prompt version, model, document). Tests, CI and the
//    eval use it. A missing recording is an ERROR (RecordedMissingError), never a live call and never an empty answer:
//    a changed prompt, input or model must fail loudly until the recording is made again.

export const DISABLED_ID = 'disabled';
export const RECORDED_ID = 'recorded';

export class DisabledProvider implements ExtractionProvider {
  readonly id = DISABLED_ID;
  constructor(readonly model: string = 'none') {}

  extract(): Promise<ProviderOutcome> {
    return Promise.resolve({ ok: false, code: 'unavailable', usage: NO_USAGE, latencyMs: 0 });
  }
}

export interface Recording {
  /** The model's text exactly as it would have been returned: valid JSON, or deliberately not. */
  readonly raw: string;
  readonly usage: Usage;
  readonly latencyMs?: number;
  /** Written by hand, not by a model: tests the pipeline, not the model. Carried into the call record. */
  readonly synthetic: true;
  /** What the hand-written answer is for, for the reader of the file. */
  readonly note?: string;
}

/** The key of a recording. Anything that changes what a model would see changes the key. */
export const recordingKey = (promptVersion: string, model: string, document: string): string =>
  sha256(`${promptVersion}\n${model}\n${document}`);

export class RecordedMissingError extends Error {
  readonly code = 'recording_missing';
  constructor(
    readonly key: string,
    readonly model: string,
  ) {
    // The key is a hash; no document text in the message.
    super(`no recording for model ${model} and input ${key.slice(0, 16)}…`);
    this.name = 'RecordedMissingError';
  }
}

export class RecordedProvider implements ExtractionProvider {
  readonly id = RECORDED_ID;
  /** How often each key was asked for: the eval and tests assert "no call" and "one call". */
  readonly calls = new Map<string, number>();

  constructor(
    readonly model: string,
    private readonly recordings: ReadonlyMap<string, Recording>,
  ) {}

  extract(input: ProviderInput, _options: ProviderOptions): Promise<ProviderOutcome> {
    const key = recordingKey(input.promptVersion, this.model, input.document);
    this.calls.set(key, (this.calls.get(key) ?? 0) + 1);
    const recording = this.recordings.get(key);
    if (!recording) return Promise.reject(new RecordedMissingError(key, this.model));
    return Promise.resolve({
      ok: true,
      raw: recording.raw,
      usage: recording.usage,
      latencyMs: recording.latencyMs ?? 0,
    });
  }

  get totalCalls(): number {
    let n = 0;
    for (const c of this.calls.values()) n += c;
    return n;
  }
}
