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
 * not render once empty and again with the stored value. On the server (and
 * during hydration) the value is null.
 */
export function useLocalStorageItem(key: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(key)
      } catch {
        return null
      }
    },
    () => null
  )
}

/** Parses a stored JSON string; null when missing or malformed. */
export function parseStoredJSON<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}
