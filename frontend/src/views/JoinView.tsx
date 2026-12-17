import { useState, type FormEvent } from 'react';
import {
  generateParticipantKeys,
  sha256Hex,
  signData,
  wrapKeyBundleWithPassphrase,
  type ParticipantKeyBundle,
} from '@sss/core';
import { Check, CloudUpload, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { getKeyFingerprint, saveKeyBundle } from '../vault';

interface JoinViewProps {
  groupId: string;
  inviteToken: string;
  onJoined: (groupId: string, participantId: string) => void;
}

export function JoinView({ groupId, inviteToken, onJoined }: JoinViewProps) {
  const [displayName, setDisplayName] = useState('');
  const [wishlist, setWishlist] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joinedState, setJoinedState] = useState<{
    participantId: string;
    bundle: ParticipantKeyBundle;
    keyBackupJson: string;
    fingerprint: string;
  } | null>(null);
  const [copiedBackup, setCopiedBackup] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudSynced, setCloudSynced] = useState(false);
  const [cloudError, setCloudError] = useState<string | null>(null);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const bundle = await generateParticipantKeys();
      const fingerprint = await getKeyFingerprint(bundle.encPublicKeySpki);

      const res = await api.joinGroup(groupId, {
        inviteToken,
        displayName,
        wishlist,
        encPublicKey: bundle.encPublicKeySpki,
        signPublicKey: bundle.signPublicKeySpki,
      });

      saveKeyBundle(groupId, res.participantId, bundle);
      setJoinedState({
        participantId: res.participantId,
        bundle,
        keyBackupJson: JSON.stringify(bundle),
        fingerprint,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join group.');
    } finally {
      setSubmitting(false);
    }
  }

  async function copyBackup() {
    if (!joinedState) return;
    await navigator.clipboard.writeText(joinedState.keyBackupJson);
    setCopiedBackup(true);
    setTimeout(() => setCopiedBackup(false), 1800);
  }

  async function handleCloudVaultSync() {
    if (!joinedState) return;
    setCloudError(null);
    setCloudSyncing(true);
    try {
      const wrapped = await wrapKeyBundleWithPassphrase(
        joinedState.bundle,
        passphrase,
        `${groupId}:${joinedState.participantId}`
      );
      const cipherHash = await sha256Hex(wrapped.aead.ciphertextB64);
      const sig = await signData(
        joinedState.bundle.signPrivateKeyPkcs8,
        `VAULT_SAVE|${groupId}|${joinedState.participantId}|${cipherHash}`
      );
      await api.saveVault(groupId, {
        participantId: joinedState.participantId,
        wrappedVault: wrapped,
        signature: sig,
      });
      setCloudSynced(true);
    } catch (err) {
      setCloudError(err instanceof Error ? err.message : 'Cloud vault sync failed.');
    } finally {
      setCloudSyncing(false);
    }
  }

  if (joinedState) {
    return (
      <section className="rounded-lg border border-[#e5e2dc] bg-white p-6 sm:p-8">
        <div className="flex items-center gap-2 text-[#14532d]">
          <ShieldCheck className="h-5 w-5" />
          <h1 className="text-xl font-semibold text-[#111827]">Key Vault Ready</h1>
        </div>
        <p className="mt-2 text-sm text-[#4b5563]">
          Your browser generated separate <strong>RSA-OAEP</strong> (encryption) and{' '}
          <strong>ECDSA P-256</strong> (signing) keypairs. Only public keys (fingerprint{' '}
          <code className="font-mono text-xs">{joinedState.fingerprint}</code>) were sent to AWS.
        </p>

        <div className="mt-5 rounded-md border border-[#e5e2dc] bg-[#faf8f5] p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#111827]">
              Key Bundle Backup (Keep Secret)
            </span>
            <button
              type="button"
              onClick={copyBackup}
              className="inline-flex items-center gap-1 rounded border border-[#d1cdc4] bg-white px-2.5 py-1 text-xs font-medium text-[#111827] hover:bg-[#f3f0ea]"
            >
              {copiedBackup ? (
                <Check className="h-3.5 w-3.5 text-[#14532d]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedBackup ? 'Copied' : 'Copy Bundle'}
            </button>
          </div>
          <textarea
            readOnly
            rows={3}
            aria-label="Private key backup"
            value={joinedState.keyBackupJson}
            className="mt-2 w-full rounded border border-[#d1cdc4] bg-white p-2 font-mono text-[11px] text-[#374151]"
          />
        </div>

        <div className="mt-4 rounded-md border border-[#e5e2dc] bg-[#faf8f5] p-4">
          <p className="text-xs font-medium text-[#111827]">
            Optional: Sync Encrypted Vault for Cross-Device Recovery
          </p>
          <p className="mt-0.5 text-xs text-[#6b7280]">
            Your browser encrypts your keys with PBKDF2 (600,000 iterations) + AES-GCM before
            uploading. The server never sees your passphrase or keys.
          </p>
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
            <input
              type="password"
              aria-label="Vault recovery passphrase"
              placeholder="Choose recovery passphrase (min 6 chars)"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              className="flex-1 rounded border border-[#d1cdc4] bg-white px-3 py-1.5 text-xs"
            />
            <button
              type="button"
              disabled={cloudSyncing || cloudSynced || passphrase.length < 6}
              onClick={handleCloudVaultSync}
              className="inline-flex items-center justify-center gap-1.5 rounded border border-[#14532d] bg-white px-3 py-1.5 text-xs font-medium text-[#14532d] hover:bg-[#f0fdf4] disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              {cloudSynced ? 'Encrypted Vault Synced' : cloudSyncing ? 'Encrypting...' : 'Sync Encrypted Vault'}
            </button>
          </div>
          {cloudError && <p className="mt-2 text-xs text-[#991b1b]">{cloudError}</p>}
        </div>

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={() => onJoined(groupId, joinedState.participantId)}
            className="rounded-md bg-[#14532d] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534]"
          >
            Go to Blind Reveal Page
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-[#e5e2dc] bg-white p-6 sm:p-8">
      <div className="mb-6 border-b border-[#e5e2dc] pb-4">
        <div className="flex items-center gap-2 text-[#14532d]">
          <KeyRound className="h-5 w-5" />
          <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
            Join Exchange & Generate Keypair
          </h1>
        </div>
        <p className="mt-1.5 text-sm text-[#4b5563]">
          Joining group <code className="rounded bg-[#f3f0ea] px-1.5 py-0.5 text-xs">{groupId}</code>.
          Your private keys never leave your browser.
        </p>
      </div>

      <form onSubmit={handleJoin} className="space-y-5">
        <div>
          <label htmlFor="display-name" className="block text-sm font-medium text-[#111827]">
            Your Display Name
          </label>
          <input
            id="display-name"
            type="text"
            required
            placeholder="e.g. Alice"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-[#d1cdc4] bg-[#faf8f5] px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-[#14532d]"
          />
        </div>

        <div>
          <label htmlFor="wishlist" className="block text-sm font-medium text-[#111827]">
            Private Wishlist
          </label>
          <textarea
            id="wishlist"
            rows={4}
            required
            placeholder="Gift ideas, sizes, favorite snacks, or things to avoid..."
            value={wishlist}
            onChange={(e) => setWishlist(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-[#d1cdc4] bg-[#faf8f5] px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-[#14532d]"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#991b1b]"
          >
            {error}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-[#14532d] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#166534] disabled:opacity-50"
          >
            {submitting ? 'Generating RSA-OAEP + ECDSA Keys...' : 'Generate Keys & Join Group'}
          </button>
        </div>
      </form>
    </section>
  );
}
