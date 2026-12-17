import { useCallback, useEffect, useState } from 'react';
import {
  decryptEnvelope,
  encryptEnvelope,
  sha256Hex,
  signData,
  unwrapKeyBundleWithPassphrase,
  type EncryptedEnvelopePayload,
  type ParticipantKeyBundle,
} from '@sss/core';
import { CloudDownload, Lock, RefreshCw, ShieldCheck, Unlock, UserMinus } from 'lucide-react';
import { api, type EnvelopeResponse, type GroupDetailsResponse } from '../api';
import { loadKeyBundle, saveKeyBundle } from '../vault';

interface RevealViewProps {
  groupId: string;
  participantId: string;
  onEnvelopeLoaded?: (envelopeBase64: string | null) => void;
}

export function RevealView({ groupId, participantId, onEnvelopeLoaded }: RevealViewProps) {
  const [data, setData] = useState<EnvelopeResponse | null>(null);
  const [group, setGroup] = useState<GroupDetailsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [bundleInput, setBundleInput] = useState(() => {
    const existing = loadKeyBundle(groupId, participantId);
    return existing ? JSON.stringify(existing) : '';
  });
  const [decrypted, setDecrypted] = useState<EncryptedEnvelopePayload | null>(null);
  const [restorePassphrase, setRestorePassphrase] = useState('');
  const [restoringCloud, setRestoringCloud] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [envRes, grpRes] = await Promise.all([
        api.getEnvelope(groupId, participantId),
        api.getGroup(groupId),
      ]);
      setData((prev) => {
        if (prev && prev.envelopeVersion !== envRes.envelopeVersion) {
          setDecrypted(null);
        }
        return envRes;
      });
      setGroup(grpRes);
      onEnvelopeLoaded?.(envRes.encryptedEnvelope);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load envelope.');
    } finally {
      setLoading(false);
    }
  }, [groupId, participantId, onEnvelopeLoaded]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const shouldPoll =
      Boolean(data) &&
      data?.status !== 'INACTIVE' &&
      data?.groupStatus !== 'REPAIR_BLOCKED';
    if (!shouldPoll) return;

    const timer = window.setInterval(() => {
      if (!document.hidden) {
        refresh();
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [data, refresh]);

  function parseBundleInput(): ParticipantKeyBundle | null {
    const stored = loadKeyBundle(groupId, participantId);
    if (stored) return stored;
    if (!bundleInput.trim()) return null;
    try {
      return JSON.parse(bundleInput.trim()) as ParticipantKeyBundle;
    } catch {
      return null;
    }
  }

  async function handleDecrypt() {
    if (!data?.encryptedEnvelope) return;
    setError(null);
    const bundle = parseBundleInput();
    if (!bundle) {
      setError('Paste a valid Key Bundle JSON backup to decrypt this envelope.');
      return;
    }
    try {
      const payload = await decryptEnvelope(bundle.encPrivateKeyPkcs8, data.encryptedEnvelope, {
        roomId: groupId,
        giverId: participantId,
        edgeVersion: data.envelopeVersion,
        rosterHash: data.rosterHash,
      });
      // Persist only after decryption succeeds so a wrong key never locks out the input.
      saveKeyBundle(groupId, participantId, bundle);
      setDecrypted(payload);
    } catch {
      setError('Decryption failed. Verify your private key and AAD context.');
    }
  }

  async function handleCloudRestore() {
    setError(null);
    setRestoringCloud(true);
    try {
      const { wrappedVault } = await api.getVault(groupId, participantId);
      const restored = await unwrapKeyBundleWithPassphrase(wrappedVault, restorePassphrase);
      saveKeyBundle(groupId, participantId, restored);
      setBundleInput(JSON.stringify(restored));
      setStatusMessage('Cloud vault unwrapped locally in your browser.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to unwrap cloud vault. Check your passphrase.'
      );
    } finally {
      setRestoringCloud(false);
    }
  }

  async function handleInitiateDropout() {
    setError(null);
    setStatusMessage(null);
    const bundle = parseBundleInput();
    if (!bundle) {
      setError('Key bundle required to sign dropout request.');
      return;
    }
    try {
      const signature = await signData(
        bundle.signPrivateKeyPkcs8,
        `DROPOUT_INITIATE|${groupId}|${participantId}`
      );
      await api.initiateDropout(groupId, participantId, { signature });
      setStatusMessage('Dropout initiated. Waiting for your Secret Santa to claim the handoff.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initiate dropout.');
    }
  }

  async function handleClaimHandoff(dropoutId: string) {
    if (!data) return;
    setError(null);
    setStatusMessage(null);
    const bundle = parseBundleInput();
    if (!bundle) {
      setError('Key bundle required to sign handoff claim.');
      return;
    }
    try {
      const msg = `HANDOFF_CLAIM|${groupId}|${dropoutId}|${participantId}|${data.envelopeVersion}`;
      const signature = await signData(bundle.signPrivateKeyPkcs8, msg);
      await api.claimHandoff(groupId, {
        dropoutId,
        predecessorId: participantId,
        predecessorEdgeVersion: data.envelopeVersion,
        signature,
      });
      setStatusMessage('Signed HANDOFF_CLAIM submitted. Waiting for dropped participant to re-encrypt.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to claim handoff.');
    }
  }

  async function handleFulfillHandoff(
    dropoutId: string,
    predecessorId: string,
    predecessorEncPublicKey: string,
    predecessorEdgeVersion: number
  ) {
    if (!data?.encryptedEnvelope || !group) return;
    setError(null);
    setStatusMessage(null);
    const bundle = parseBundleInput();
    if (!bundle) {
      setError('Key bundle required to decrypt your successor and sign handoff.');
      return;
    }
    try {
      // B decrypts B -> C locally
      const myMatch = await decryptEnvelope(bundle.encPrivateKeyPkcs8, data.encryptedEnvelope, {
        roomId: groupId,
        giverId: participantId,
        edgeVersion: data.envelopeVersion,
        rosterHash: data.rosterHash,
      });

      const predecessorName =
        group.participants.find((p) => p.participantId === predecessorId)?.displayName ?? '';
      const violatesForbidden = group.forbiddenNamePairs.some(
        (fp) =>
          fp.giverName.toLowerCase() === predecessorName.toLowerCase() &&
          fp.recipientName.toLowerCase() === myMatch.recipientName.toLowerCase()
      );

      if (violatesForbidden) {
        await api.fulfillHandoff(groupId, { dropoutId, violatedForbiddenPair: true });
        setStatusMessage('Splicing A -> C violates a forbidden pair. Room marked REPAIR_BLOCKED.');
        await refresh();
        return;
      }

      const nextEdgeVersion = predecessorEdgeVersion + 1;
      const newEnvelope = await encryptEnvelope(
        predecessorEncPublicKey,
        {
          protocol: 'ss-sorted/v1',
          roomId: groupId,
          giverId: predecessorId,
          recipientId: myMatch.recipientId,
          recipientName: myMatch.recipientName,
          wishlist: myMatch.wishlist,
          edgeVersion: nextEdgeVersion,
          drawnAt: new Date().toISOString(),
        },
        {
          roomId: groupId,
          giverId: predecessorId,
          edgeVersion: nextEdgeVersion,
          rosterHash: data.rosterHash,
        }
      );

      const newCipherHash = await sha256Hex(newEnvelope);
      const fulfillMsg = `HANDOFF_FULFILL|${groupId}|${dropoutId}|${predecessorId}|${newCipherHash}`;
      const signature = await signData(bundle.signPrivateKeyPkcs8, fulfillMsg);

      const res = await api.fulfillHandoff(groupId, {
        dropoutId,
        newEncryptedEnvelope: newEnvelope,
        signature,
      });
      setStatusMessage(
        `Cooperative handoff complete! Rotated ${res.rotatedEnvelopesCount} envelope (for ${res.affectedGiverId}, now v${res.updatedEnvelopeVersion}).`
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fulfill handoff.');
    }
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-[#e5e2dc] bg-white p-8 text-sm text-[#6b7280]">
        Loading encrypted envelope...
      </div>
    );
  }

  if (!data || !group) {
    return (
      <div role="alert" className="rounded-lg border border-[#fecaca] bg-[#fef2f2] p-6 text-sm text-[#991b1b]">
        <p>{error || 'Envelope not found.'}</p>
        <a
          href="/"
          className="mt-3 inline-block rounded border border-[#991b1b] bg-white px-3 py-1.5 text-xs font-medium text-[#991b1b] hover:bg-[#fef2f2]"
        >
          Create a New Group
        </a>
      </div>
    );
  }

  const pendingClaimForMyRecipient =
    decrypted &&
    group.handoffs.find(
      (h) => h.dropoutId === decrypted.recipientId && h.state === 'PENDING_CLAIM'
    );

  const myClaimedDropout =
    data.status === 'DROPOUT_PENDING' &&
    group.handoffs.find((h) => h.dropoutId === participantId && h.state === 'CLAIMED');

  return (
    <section className="space-y-6">
      <div className="rounded-lg border border-[#e5e2dc] bg-white p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#e5e2dc] pb-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
              {data.groupName} — {data.displayName}
            </h1>
            <p className="mt-1 text-sm text-[#4b5563]">
              Budget: <strong>{data.budget}</strong> · Envelope v{data.envelopeVersion} · Status:{' '}
              <strong className="font-mono text-xs">{data.status}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#d1cdc4] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] hover:bg-[#f3f0ea]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        {statusMessage && (
          <div className="mt-4 rounded-md border border-[#bbf7d0] bg-[#f0fdf4] p-4 text-xs text-[#14532d]">
            {statusMessage}
          </div>
        )}

        {data.status === 'INACTIVE' && (
          <div className="mt-4 rounded-md border border-[#fecaca] bg-[#fef2f2] p-4 text-sm text-[#991b1b]">
            You are inactive in this exchange. Your envelope has been cleared.
          </div>
        )}

        {myClaimedDropout && myClaimedDropout.predecessorId && (
          <div className="mt-4 rounded-md border border-[#fde68a] bg-[#fffbeb] p-4 text-sm text-[#92400e]">
            <p className="font-medium">Cooperative Handoff Requested</p>
            <p className="mt-1 text-xs">
              Your Secret Santa (<code>{myClaimedDropout.predecessorId}</code>) has claimed the
              handoff. Approve below to decrypt your recipient locally and re-encrypt it for them.
            </p>
            <button
              type="button"
              onClick={() =>
                handleFulfillHandoff(
                  myClaimedDropout.dropoutId,
                  myClaimedDropout.predecessorId!,
                  myClaimedDropout.predecessorEncPublicKey!,
                  myClaimedDropout.predecessorEdgeVersion!
                )
              }
              className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-[#14532d] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#166534]"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              Approve & Re-Encrypt Successor
            </button>
          </div>
        )}

        {data.status !== 'INACTIVE' && !data.encryptedEnvelope && (
          <div className="mt-6 rounded-md border border-[#fde68a] bg-[#fffbeb] p-4 text-sm text-[#92400e]">
            The organizer has not run the blind draw yet. Check back once the draw is complete.
          </div>
        )}

        {data.status !== 'INACTIVE' && data.encryptedEnvelope && (
          <div className="mt-6 space-y-5">
            <div className="rounded-md border border-[#e5e2dc] bg-[#faf8f5] p-4">
              <div className="flex items-center gap-1.5 text-xs font-medium text-[#374151]">
                <Lock className="h-3.5 w-3.5 text-[#14532d]" />
                Server-Stored Ciphertext Envelope (AAD-Bound)
              </div>
              <pre className="mt-2 max-h-24 overflow-y-auto break-all whitespace-pre-wrap rounded border border-[#e5e2dc] bg-white p-2.5 font-mono text-[11px] text-[#4b5563]">
                {data.encryptedEnvelope}
              </pre>
            </div>

            {!loadKeyBundle(groupId, participantId) && (
              <div className="space-y-3 rounded-md border border-[#e5e2dc] bg-[#faf8f5] p-4">
                <div>
                  <p className="text-xs font-medium text-[#111827]">
                    Restore from Cloud Vault (Passphrase)
                  </p>
                  <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
                    <input
                      type="password"
                      aria-label="Cloud vault passphrase"
                      placeholder="Enter your recovery passphrase..."
                      value={restorePassphrase}
                      onChange={(e) => setRestorePassphrase(e.target.value)}
                      className="flex-1 rounded border border-[#d1cdc4] bg-white px-3 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={restoringCloud || restorePassphrase.length < 6}
                      onClick={handleCloudRestore}
                      className="inline-flex items-center justify-center gap-1.5 rounded border border-[#14532d] bg-white px-3 py-1.5 text-xs font-medium text-[#14532d] hover:bg-[#f0fdf4] disabled:opacity-50"
                    >
                      <CloudDownload className="h-3.5 w-3.5" />
                      {restoringCloud ? 'Unwrapping...' : 'Restore Cloud Vault'}
                    </button>
                  </div>
                </div>
                <div>
                  <label htmlFor="bundle-input" className="block text-xs font-medium text-[#111827]">
                    Or Paste Key Bundle JSON Backup
                  </label>
                  <textarea
                    id="bundle-input"
                    rows={3}
                    placeholder="Paste your Key Bundle JSON..."
                    value={bundleInput}
                    onChange={(e) => setBundleInput(e.target.value)}
                    className="mt-1 w-full rounded-md border border-[#d1cdc4] bg-white p-2 font-mono text-xs"
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleDecrypt}
                className="inline-flex items-center gap-2 rounded-md bg-[#14532d] px-4 py-2 text-sm font-medium text-white hover:bg-[#166534]"
              >
                <Unlock className="h-4 w-4" />
                Decrypt Match Locally
              </button>

              {data.status === 'ACTIVE' && (
                <button
                  type="button"
                  onClick={handleInitiateDropout}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#fecaca] bg-white px-3.5 py-2 text-xs font-medium text-[#991b1b] hover:bg-[#fef2f2]"
                >
                  <UserMinus className="h-3.5 w-3.5" />
                  Initiate Drop Out
                </button>
              )}
            </div>

            {decrypted && (
              <div className="rounded-lg border-2 border-[#14532d] bg-[#f0fdf4] p-5">
                <p className="text-xs font-medium uppercase tracking-wider text-[#14532d]">
                  Decrypted In Browser
                </p>
                <h2 className="mt-1 text-xl font-semibold text-[#111827]">
                  You are Secret Santa for: {decrypted.recipientName}
                </h2>
                <div className="mt-3 rounded border border-[#bbf7d0] bg-white p-3">
                  <p className="text-xs font-medium text-[#4b5563]">Their Wishlist</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-[#111827]">
                    {decrypted.wishlist || 'No wishlist provided.'}
                  </p>
                </div>

                {pendingClaimForMyRecipient && (
                  <div className="mt-4 rounded border border-[#fde68a] bg-[#fffbeb] p-3 text-xs text-[#92400e]">
                    <strong>{decrypted.recipientName}</strong> has initiated a dropout. Claim the
                    handoff so they can re-encrypt their successor directly for you.
                    <div className="mt-2">
                      <button
                        type="button"
                        onClick={() => handleClaimHandoff(decrypted.recipientId)}
                        className="rounded bg-[#14532d] px-3 py-1.5 font-medium text-white hover:bg-[#166534]"
                      >
                        Claim Handoff (Sign with ECDSA)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="mt-4 rounded-md border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#991b1b]">
            {error}
          </div>
        )}
      </div>
    </section>
  );
}
