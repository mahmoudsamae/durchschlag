import { createServer } from 'node:http';

import { authSecret, trustedProxyHeader } from './lib/auth/config.ts';
import { stampClientIp } from './lib/auth/client-ip.ts';

// The server of the web app (`pnpm dev`, `pnpm start`): Next.js behind a few lines of our own, for one reason. Route
// handlers and server actions cannot see the socket, and a header the client sends is not to be believed, so every
// request gets the client address stamped here, with a proof (lib/auth/client-ip.ts). The address feeds the rate
// limits of the sign-in (ADR-0016). Behind our proxy, TRUSTED_PROXY names the one header that carries it.

// `node server.ts --production` is what `pnpm start` runs; without it this is the development server.
const env: Record<string, string | undefined> = process.env;
if (process.argv.includes('--production')) env['NODE_ENV'] = 'production';
const dev = env['NODE_ENV'] !== 'production';
const hostname = process.env['HOSTNAME'] ?? '127.0.0.1';
const port = Number(process.env['PORT'] ?? 3001);

// A broken setting stops the server here, before it listens.
const secret = authSecret();
const trustedHeader = trustedProxyHeader();
// The app code is bundled separately from this file; handing it the secret through the environment makes sure both
// sides use the same one, also when the secret was invented for development.
env['RATE_LIMIT_SECRET'] ??= secret;

// Imported after NODE_ENV is settled: Next.js reads it when it loads.
const { default: next } = await import('next');

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

await app.prepare();

createServer((request, response) => {
  stampClientIp(request.headers, request.socket.remoteAddress, { secret, trustedHeader });
  void handle(request, response);
}).listen(port, hostname, () => {
  process.stdout.write(`ready on http://${hostname}:${String(port)}\n`);
});
