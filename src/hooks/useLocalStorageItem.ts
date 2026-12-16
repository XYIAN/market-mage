'use client'

import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  // Other tabs
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

/** Tells every useLocalStorageItem in this tab to read localStorage again. */
export function notifyLocalStorageChange(): void {
  for (const listener of listeners) listener()
}

/** Writes (or removes, for null) a localStorage item and notifies readers. */
export function writeLocalStorageItem(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch (error) {
    console.error(`Error writing ${key} to localStorage:`, error)
  }
  notifyLocalStorageChange()
}

/**
 * The raw string stored under `key`, kept in sync with writes made through
 * writeLocalStorageItem / notifyLocalStorageChange and with other tabs.
 *
 * Reads localStorage during render instead of in an effect, so a page does
 * not render once empty and again with the stored value.
 *
 * - `undefined`: not known yet. This is the value on the server and during
 *   hydration, where localStorage cannot be read; React then re-renders with
 *   the stored value.
 * - `null`: known to be missing.
 * - a string: the stored value.
 *
 * UI that must not flash for returning visitors (the cookie banner) should
 * treat `undefined` as "do not show yet", not as "missing".
 */
export function useLocalStorageItem(key: string): string | null | undefined {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(key)
      } catch {
        return null
      }
    },
    () => undefined
  )
}

/** Parses a stored JSON string; null when missing or malformed. */
export function parseStoredJSON<T>(raw: string | null | undefined): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}
