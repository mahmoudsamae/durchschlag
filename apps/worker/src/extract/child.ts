import { spawn } from 'node:child_process';

// Runs an untrusted-input parser in a separate Node process (ADR-0014). Why a process and not a worker_thread: a
// thread shares the parent's `process.env` (WORKER_DATABASE_URL and other secrets) and its address space, so a
// parser bug triggered by a hostile file would run next to the database credentials. The child gets:
//  - an EMPTY environment (`env: {}`), so it holds no secret even if it is fully compromised;
//  - a heap cap (`--max-old-space-size`), a hard timeout and SIGKILL;
//  - its input as bytes on stdin, and nothing else (no arguments with content, no files);
//  - a cap on what it may write back. The parent validates the output with zod before using any of it.

export interface ChildOptions {
  /** Absolute path of the child's JavaScript entry. */
  readonly script: string;
  readonly input: Uint8Array;
  readonly timeoutMs: number;
  readonly maxOldSpaceMb: number;
  readonly maxOutputBytes: number;
  readonly signal?: AbortSignal;
}

export type ChildOutcome =
  | { readonly kind: 'exit'; readonly code: number | null; readonly stdout: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'output_too_large' }
  | { readonly kind: 'aborted' }
  | { readonly kind: 'spawn_failed' };

export function runChild(options: ChildOptions): Promise<ChildOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: ChildOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (outcome.kind !== 'exit' && child.exitCode === null) child.kill('SIGKILL');
      resolve(outcome);
    };

    const child = spawn(
      process.execPath,
      [`--max-old-space-size=${String(options.maxOldSpaceMb)}`, options.script],
      // An empty environment: no database URL, no secret, no proxy settings, no NODE_OPTIONS.
      { env: {}, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );

    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxOutputBytes) {
        finish({ kind: 'output_too_large' });
        return;
      }
      chunks.push(chunk);
    });
    child.once('error', () => {
      finish({ kind: 'spawn_failed' });
    });
    child.once('close', (code) => {
      finish({ kind: 'exit', code, stdout: Buffer.concat(chunks).toString('utf8') });
    });
    // A child that dies early closes stdin; the write error is expected and the exit code tells the story.
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);

    const timer = setTimeout(() => {
      finish({ kind: 'timeout' });
    }, options.timeoutMs);
    const onAbort = () => {
      finish({ kind: 'aborted' });
    };
    if (options.signal?.aborted) onAbort();
    else options.signal?.addEventListener('abort', onAbort, { once: true });
  });
}
