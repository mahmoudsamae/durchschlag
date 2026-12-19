import { createLocalStorage as createStore, type FileStore } from '@durchschlag/storage';

// File storage of the web app (ADR-0013, ADR-0017). Keys, the write-once store and its tests live in
// @durchschlag/storage, shared with the worker; this file only adds what belongs to the web app: the signed URLs.
// The browser never sees a key or a path; it gets a short-lived signed URL of the files route (signing.ts).

export {
  artifactKey,
  defaultStorageRoot,
  isStorageKey,
  keyPath,
  originalKey,
  reviewPdfKey,
} from '@durchschlag/storage';

export interface StorageAdapter extends FileStore {
  /** URL of the files route for a document, valid for `ttlSeconds` (signing.ts). */
  signedUrl(input: { tenantId: string; documentId: string }, ttlSeconds?: number): string;
}

export function createLocalStorage(
  root: string,
  sign: StorageAdapter['signedUrl'],
): StorageAdapter {
  return { ...createStore(root), signedUrl: sign };
}
