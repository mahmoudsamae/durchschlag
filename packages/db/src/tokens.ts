import { createHash, randomBytes } from 'node:crypto';

// Bearer secrets of the account system (ADR-0016): login links, invitations and session ids. 32 random bytes from
// the system CSPRNG, shown to the user once as base64url (43 characters). The database sees only the sha256.
// A high-entropy random value needs no slow hash (OWASP Forgot Password and Session Management cheat sheets).

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** A fresh secret: 32 random bytes as base64url. */
export const newToken = (): string => randomBytes(32).toString('base64url');

/** True for a string shaped like `newToken()`. Check before hashing anything that came from a request. */
export const isTokenShaped = (value: unknown): value is string =>
  typeof value === 'string' && TOKEN_FORMAT.test(value);

/** sha256 of a token, as the 32 bytes the database stores. */
export const hashToken = (token: string): Buffer =>
  createHash('sha256').update(token, 'utf8').digest();
