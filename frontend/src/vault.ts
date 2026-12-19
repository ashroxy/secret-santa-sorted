import type { ParticipantKeyBundle } from '@sss/core';

const IDB_NAME = 'sss_vault_v1';
const IDB_STORE = 'keybundles';

function storageKey(groupId: string, participantId: string): string {
  return `sss_keybundle_${groupId}_${participantId}`;
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveKeyBundleAsync(
  groupId: string,
  participantId: string,
  bundle: ParticipantKeyBundle
): Promise<void> {
  const key = storageKey(groupId, participantId);
  const db = await openVaultDb();
  if (db) {
    const saved = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(bundle, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    db.close();
    if (saved) return;
  }
  localStorage.setItem(key, JSON.stringify(bundle));
}

export async function loadKeyBundleAsync(
  groupId: string,
  participantId: string
): Promise<ParticipantKeyBundle | null> {
  const key = storageKey(groupId, participantId);
  const db = await openVaultDb();
  if (db) {
    const fromIdb = await new Promise<ParticipantKeyBundle | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve((req.result as ParticipantKeyBundle | undefined) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    db.close();
    if (fromIdb) return fromIdb;
  }
  // Transparent migration from legacy localStorage entry into IndexedDB
  const legacy = loadKeyBundle(groupId, participantId);
  if (legacy && db !== null) {
    await saveKeyBundleAsync(groupId, participantId, legacy);
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage removal errors in restricted browser contexts
    }
  }
  return legacy;
}

export async function deleteGroupKeyBundlesAsync(groupId: string): Promise<void> {
  const prefix = `sss_keybundle_${groupId}_`;
  const db = await openVaultDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.getAllKeys();
        req.onsuccess = () => {
          for (const k of req.result) {
            if (typeof k === 'string' && k.startsWith(prefix)) {
              store.delete(k);
            }
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  try {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(prefix)) localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage removal errors in restricted browser contexts
  }
}

export async function deleteKeyBundleAsync(groupId: string, participantId: string): Promise<void> {
  const key = storageKey(groupId, participantId);
  const db = await openVaultDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors in restricted browser contexts
  }
}

export function saveKeyBundle(
  groupId: string,
  participantId: string,
  bundle: ParticipantKeyBundle
): void {
  localStorage.setItem(storageKey(groupId, participantId), JSON.stringify(bundle));
  void saveKeyBundleAsync(groupId, participantId, bundle);
}

export function loadKeyBundle(groupId: string, participantId: string): ParticipantKeyBundle | null {
  const raw = localStorage.getItem(storageKey(groupId, participantId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ParticipantKeyBundle;
  } catch {
    return null;
  }
}

export function saveAdminToken(groupId: string, adminToken: string): void {
  localStorage.setItem(`sss_admin_${groupId}`, adminToken);
}

export function loadAdminToken(groupId: string): string | null {
  return localStorage.getItem(`sss_admin_${groupId}`);
}

export async function getKeyFingerprint(publicKeySpki: string): Promise<string> {
  const bytes = new TextEncoder().encode(publicKeySpki);
  const digest = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, '0')
  )
    .join(':')
    .toUpperCase();
}
