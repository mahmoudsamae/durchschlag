import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildModelInput, recordingKey, type Recording, visibleOnly } from '@durchschlag/ai';
import { loadPrompt } from '@durchschlag/ai/node';
import { INTAKE_MIME, type TextModel } from '@durchschlag/core';
import { readTextModel } from '@durchschlag/worker';
import { z } from 'zod';

import { AI_SPECS, type Answer, type AiSpec, rawAnswerOf, SYNTHETIC_USAGE } from './ai-specs.js';
import { EVAL_ROOT, fixturePath } from './generate.js';

// The recorded model answers of the AI eval. Written by hand, labelled synthetic: "tests the pipeline, not the model".
// Each entry is keyed by sha256(prompt version + model + the redacted document), exactly what the pipeline sends, so a
// changed prompt, document or model leaves the committed key without a match and the eval fails with "no recording"
// until the recordings are generated again (`pnpm --filter @durchschlag/eval generate`). Never a live call, never an
// empty answer.

export const AI_MODELS = { small: 'claude-haiku-5-5', large: 'claude-sonnet-5-5' } as const;
/** Same limits as the worker's defaults, so the recorded input is the input production would send. */
export const AI_LIMITS = { maxInputChars: 40_000, maxOutputTokens: 4_096 } as const;
/** The clock of the date checks: fixed, so a fixture does not age out of the plausibility window. */
export const AI_TODAY = new Date('2026-12-17T00:00:00Z');

export const RECORDINGS_PATH = join(EVAL_ROOT, 'recordings', 'ai-recordings.json');

export const RecordingFileSchema = z.strictObject({
  synthetic: z.literal(true),
  note: z.string(),
  promptVersion: z.string(),
  promptHash: z.string().regex(/^[0-9a-f]{64}$/),
  recordings: z.array(
    z.strictObject({
      key: z.string().regex(/^[0-9a-f]{64}$/),
      fixture: z.string(),
      model: z.string(),
      /** What the hand-written answer is for. */
      note: z.string(),
      raw: z.string(),
      usage: z.strictObject({
        inputTokens: z.number().int().min(0),
        outputTokens: z.number().int().min(0),
        cacheWriteTokens: z.number().int().min(0),
        cacheReadTokens: z.number().int().min(0),
      }),
      latencyMs: z.number().int().min(0),
    }),
  ),
});
export type RecordingFile = z.infer<typeof RecordingFileSchema>;

export async function textModelOf(spec: AiSpec): Promise<TextModel> {
  const read = await readTextModel(readFileSync(fixturePath(spec.spec.id, 'docx')), INTAKE_MIME.docx);
  if (!read.ok) throw new Error(`fixture ${spec.spec.id} cannot be read: ${read.code}`);
  return read.model;
}

/** What the pipeline sends for a fixture: redacted visible text, wrapped as data. */
export async function documentOf(spec: AiSpec): Promise<string> {
  const input = buildModelInput(visibleOnly(await textModelOf(spec)).model, AI_LIMITS.maxInputChars);
  if (!input) throw new Error(`fixture ${spec.spec.id} is too large for the model input`);
  return input.document;
}

export async function buildRecordingFile(): Promise<RecordingFile> {
  const prompt = loadPrompt();
  const recordings: RecordingFile['recordings'] = [];
  for (const spec of AI_SPECS) {
    const document = await documentOf(spec);
    const plans: Array<[model: string, answer: Answer | undefined]> = [
      [AI_MODELS.small, spec.answers.small],
      [AI_MODELS.large, spec.answers.large],
    ];
    for (const [model, answer] of plans) {
      if (!answer) continue;
      recordings.push({
        key: recordingKey(prompt.version, model, document),
        fixture: spec.spec.id,
        model,
        note: answer === 'good' ? 'the correct answer, as a model that read the document well would give it' : answer.note,
        raw: rawAnswerOf(spec.spec, answer),
        usage: { ...SYNTHETIC_USAGE },
        latencyMs: 400,
      });
    }
  }
  return {
    synthetic: true,
    note: 'Synthetic, written by hand: tests the pipeline, not the model.',
    promptVersion: prompt.version,
    promptHash: prompt.hash,
    recordings,
  };
}

export const recordingsJson = async (): Promise<string> => `${JSON.stringify(await buildRecordingFile(), null, 2)}\n`;

export function loadRecordings(path = RECORDINGS_PATH): { file: RecordingFile; map: Map<string, Recording> } {
  const file = RecordingFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const map = new Map<string, Recording>();
  for (const r of file.recordings) {
    map.set(r.key, { raw: r.raw, usage: r.usage, latencyMs: r.latencyMs, synthetic: true, note: r.note });
  }
  return { file, map };
}
