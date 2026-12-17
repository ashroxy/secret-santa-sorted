import type { ParticipantKeyBundle } from '@sss/core';

function storageKey(groupId: string, participantId: string): string {
  return `sss_keybundle_${groupId}_${participantId}`;
}

export function saveKeyBundle(
  groupId: string,
  participantId: string,
  bundle: ParticipantKeyBundle
): void {
  localStorage.setItem(storageKey(groupId, participantId), JSON.stringify(bundle));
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

export async function getKeyFingerprint(publicKeySpki: string): Promise<string> {
  const bytes = new TextEncoder().encode(publicKeySpki);
  const digest = await window.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 8), (b) =>
    b.toString(16).padStart(2, '0')
  )
    .join(':')
    .toUpperCase();
}
