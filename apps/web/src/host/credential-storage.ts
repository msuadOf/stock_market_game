import { IndexedDbCredentialStore, type CredentialStore } from "../auth/credential-store.ts";

export function createBrowserCredentialStore(): CredentialStore {
  return new IndexedDbCredentialStore(globalThis.indexedDB);
}
