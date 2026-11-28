import type { KeyValueStorage } from "../config/watchlist-preferences.ts";

export function localPreferenceStorage(): KeyValueStorage {
  return window.localStorage;
}

export function sessionPreferenceStorage(): KeyValueStorage | null {
  return typeof window === "undefined" ? null : window.sessionStorage;
}
