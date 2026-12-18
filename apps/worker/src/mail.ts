import { hashToken, newToken, type MailDb, type OutboxMail } from '@durchschlag/db';

import type { Logger } from './log.js';

// Sends the mail of the outbox (ADR-0016): login links and invitations. The web process writes outbox rows and never
// sees a token. Here the secret is born (32 random bytes), its sha256 is stored, and the link goes out through an
// `EmailSender`. A real provider arrives with the deployment (session 9); until then development uses Mailpit and
// tests use the in-memory sender. With no sender configured nothing is sent and nobody can sign in: there is no
// fallback that prints a link.

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface EmailSender {
  /** Resolves when the provider accepted the message; throws otherwise. */
  send(message: EmailMessage): Promise<void>;
}

/** Collects messages in memory. Tests only. */
export class MemorySender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  /** Set to make the next sends fail, one error per call. */
  failures: Error[] = [];
  send(message: EmailMessage): Promise<void> {
    const failure = this.failures.shift();
    if (failure) return Promise.reject(failure);
    this.sent.push(message);
    return Promise.resolve();
  }
}

export interface MailpitOptions {
  /** Base URL of Mailpit's web interface and API, e.g. http://127.0.0.1:8025 (development only). */
  readonly baseUrl: string;
  readonly from?: string;
  readonly fetch?: typeof fetch;
  /** Attempts per message for 429 and 5xx answers and network errors. */
  readonly attempts?: number;
  /** Base of the exponential backoff, in milliseconds. */
  readonly backoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const retryable = (status: number): boolean => status === 429 || status >= 500;

/** Mailpit's HTTP API (POST /api/v1/send). Retries 429 and 5xx with exponential backoff, never other 4xx. */
export function mailpitSender(options: MailpitOptions): EmailSender {
  const doFetch = options.fetch ?? fetch;
  const attempts = options.attempts ?? 3;
  const backoff = options.backoffMs ?? 250;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const url = new URL('/api/v1/send', options.baseUrl).toString();
  return {
    async send(message) {
      const body = JSON.stringify({
        From: { Email: options.from ?? 'anmeldung@durchschlag.example', Name: 'Durchschlag' },
        To: [{ Email: message.to }],
        Subject: message.subject,
        Text: message.text,
        HTML: message.html,
      });
      let lastStatus = -1; // -1: no answer (network error or timeout)
      for (let attempt = 1; attempt <= attempts; attempt++) {
        let response: Response | undefined;
        try {
          response = await doFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: AbortSignal.timeout(10_000),
          });
        } catch {
          response = undefined; // retried like a 5xx
        }
        if (response?.ok) return;
        if (response) {
          lastStatus = response.status;
          if (!retryable(response.status)) {
            throw new Error(`mail provider refused (${String(response.status)})`);
          }
        }
        if (attempt < attempts) await sleep(backoff * 2 ** (attempt - 1));
      }
      throw new Error(`mail provider unavailable (${String(lastStatus)})`);
    },
  };
}

// --- the messages --------------------------------------------------------------------------------------------

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);

function layout(
  subject: string,
  de: string,
  en: string,
  link: string,
  note: string,
): EmailMessage & { html: string } {
  const text = `${de}\n\n${link}\n\n${note}\n\n---\n${en}\n\n${link}\n`;
  const html = `<!doctype html><html lang="de"><body style="font-family:system-ui,sans-serif;line-height:1.5">
<p>${escapeHtml(de)}</p><p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>
<p style="color:#555">${escapeHtml(note)}</p><hr><p>${escapeHtml(en)}</p></body></html>`;
  return { to: '', subject, text, html };
}

const NOTE =
  'Der Link ist 15 Minuten gültig und nur einmal verwendbar. Wenn Sie ihn nicht angefordert haben, ignorieren Sie diese Mail. / The link is valid for 15 minutes and works once. If you did not ask for it, ignore this mail.';

export function loginMessage(to: string, link: string): EmailMessage {
  const m = layout(
    'Ihr Anmeldelink für Durchschlag / Your sign-in link',
    'Mit diesem Link melden Sie sich bei Durchschlag an. Sie bestätigen die Anmeldung auf der nächsten Seite.',
    'Use this link to sign in to Durchschlag. You confirm the sign-in on the next page.',
    link,
    NOTE,
  );
  return { ...m, to };
}

export function inviteMessage(to: string, link: string): EmailMessage {
  const m = layout(
    'Einladung zu Durchschlag / Invitation to Durchschlag',
    'Sie wurden zu einem Unternehmen bei Durchschlag eingeladen. Mit diesem Link nehmen Sie die Einladung an. Sie bestätigen auf der nächsten Seite.',
    'You have been invited to a company on Durchschlag. Use this link to accept. You confirm on the next page.',
    link,
    'Die Einladung ist 7 Tage gültig und nur einmal verwendbar. / The invitation is valid for 7 days and works once.',
  );
  return { ...m, to };
}

// --- the cycle -----------------------------------------------------------------------------------------------

export interface MailCycleOptions {
  readonly db: MailDb;
  readonly sender: EmailSender;
  readonly workerId: string;
  /** Public address of the web app, without a trailing slash: the links point there. */
  readonly baseUrl: string;
  readonly log: Logger;
  readonly batch?: number;
  readonly leaseSeconds?: number;
  /** Lifetime of a login link in seconds. */
  readonly loginTtlSeconds?: number;
}

export interface MailCycleResult {
  readonly sent: number;
  readonly failed: number;
}

/**
 * Sends everything that is due. For each row: a new secret, its hash stored, the link mailed, the row completed.
 * A crash between mailing and completing sends the mail again with a new secret that replaces the old one: at least
 * once, never two working links. A failed send is recorded and retried by the database after a backoff.
 * Nothing about the address, the link or the error text reaches the log.
 */
export async function runMailCycle(options: MailCycleOptions): Promise<MailCycleResult> {
  const { db, workerId, log } = options;
  let sent = 0;
  let failed = 0;
  const rows = await db.claim(workerId, options.batch ?? 10, options.leaseSeconds ?? 60);
  for (const row of rows) {
    try {
      await sendOne(options, row);
      sent += 1;
    } catch (error) {
      failed += 1;
      const code = error instanceof Error ? error.name : 'Error';
      await db.fail(row, workerId, code);
      log('warn', 'mail failed', { worker_id: workerId, code, attempt: row.attempt });
    }
  }
  if (sent > 0) log('info', 'mail sent', { worker_id: workerId, status: String(sent) });
  return { sent, failed };
}

async function sendOne(options: MailCycleOptions, row: OutboxMail): Promise<void> {
  const { db, sender, workerId, baseUrl } = options;
  const token = newToken();
  const stored =
    row.kind === 'login'
      ? await db.issueLoginToken(
          row,
          workerId,
          hashToken(token),
          options.loginTtlSeconds ?? 15 * 60,
        )
      : await db.issueInviteToken(row, workerId, hashToken(token));
  if (!stored) return; // the row is no longer ours (lease lost) or the invitation was withdrawn: nothing to send
  const query = `token=${token}&email=${encodeURIComponent(row.email)}`;
  const message =
    row.kind === 'login'
      ? loginMessage(row.email, `${baseUrl}/login/confirm?${query}`)
      : inviteMessage(row.email, `${baseUrl}/invite?${query}`);
  await sender.send(message);
  await db.complete(row, workerId);
}
