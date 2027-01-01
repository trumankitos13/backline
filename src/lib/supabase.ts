// Supabase browser client for Backline.
//
// Uses the PUBLISHABLE (anon) key only — never the service_role/secret key.
// Anything read from import.meta.env is bundled into the client and shipped to
// the browser; row access is enforced server-side by RLS (see
// supabase/migrations), not by hiding this key.
//
// When the env vars are absent the app runs in demo mode (localStorage) and
// this client is never used — see src/lib/backend. `supabase` is only
// dereferenced by supabaseBackend, which is only selected when configured.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(url && anonKey);

// Same key supabase-js picks by default, named here so sign-out can clear it.
const sessionKey = isSupabaseConfigured
  ? `sb-${new URL(url).hostname.split(".")[0]}-auth-token`
  : "";

/** What this tab remembers by itself when the browser won't save anything. */
const unsaved = new Map<string, string>();

// The client would do the same by itself, but then sign-out couldn't clear it.
const sessionStore = {
  getItem(key: string): string | null {
    try {
      return unsaved.get(key) ?? localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
      unsaved.delete(key);
    } catch {
      unsaved.set(key, value);
    }
  },
  removeItem(key: string): void {
    unsaved.delete(key);
    try {
      localStorage.removeItem(key);
    } catch {
      // Nothing was saved there.
    }
  },
};

export const supabase: SupabaseClient = isSupabaseConfigured
  ? createClient(url, anonKey, { auth: { storageKey: sessionKey, storage: sessionStore } })
  : (null as unknown as SupabaseClient);

if (isSupabaseConfigured) {
  // Also heard from other tabs, which can't clear what only this one remembers.
  supabase.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") unsaved.clear();
  });
}

/** End an account's sessions on the auth server; nothing saved here changes. */
export async function endServerSession(accessToken: string, signal: AbortSignal): Promise<void> {
  await fetch(`${url}/auth/v1/logout?scope=global`, {
    method: "POST",
    headers: { apikey: anonKey, authorization: `Bearer ${accessToken}` },
    signal,
  });
}

/**
 * Drop the session saved on this device without contacting the auth server, and
 * tell every open tab.
 */
export function forgetSavedSession(): void {
  for (const suffix of ["", "-code-verifier", "-user"]) {
    sessionStore.removeItem(`${sessionKey}${suffix}`);
  }
  // The same message the client sends its other tabs when it signs out itself.
  try {
    const tabs = new BroadcastChannel(sessionKey);
    tabs.postMessage({ event: "SIGNED_OUT", session: null });
    tabs.close();
  } catch {
    // Without channels, tabs still notice that the saved session is gone.
  }
}

/** Calls back when another tab removes the session saved on this device. */
export function onSavedSessionRemoved(callback: () => void): () => void {
  const listener = (event: StorageEvent) => {
    // A null key means everything was cleared. Someone may have signed in since.
    if (event.key !== null && event.key !== sessionKey) return;
    if (sessionStore.getItem(sessionKey) === null) callback();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}
