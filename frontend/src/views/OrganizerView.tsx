import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, RefreshCw, Shuffle, UserMinus, WifiOff } from 'lucide-react';
import { api, type GroupDetailsResponse } from '../api';

interface OrganizerViewProps {
  groupId: string;
  inviteToken: string;
  adminToken: string;
  onOpenJoin: (groupId: string, token: string) => void;
  onOpenReveal: (groupId: string, participantId: string) => void;
}

export function OrganizerView({
  groupId,
  inviteToken,
  adminToken,
  onOpenJoin,
  onOpenReveal,
}: OrganizerViewProps) {
  const [group, setGroup] = useState<GroupDetailsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [drawing, setDrawing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const joinUrl = `${window.location.origin}/?view=join&group=${encodeURIComponent(groupId)}&token=${encodeURIComponent(inviteToken)}`;

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const data = await api.getGroup(groupId);
      setGroup(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load group.');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const shouldPoll =
      group?.status === 'OPEN' ||
      group?.handoffs.some((h) => h.state === 'PENDING_CLAIM' || h.state === 'CLAIMED');
    if (!shouldPoll) return;

    const timer = window.setInterval(() => {
      if (!document.hidden) {
        refresh();
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [group?.status, group?.handoffs, refresh]);

  async function copyLink() {
    await navigator.clipboard.writeText(joinUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleDraw() {
    setError(null);
    setDrawing(true);
    try {
      await api.drawGroup(groupId, adminToken);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Draw failed.');
    } finally {
      setDrawing(false);
    }
  }

  async function handleRedraw() {
    setError(null);
    setDrawing(true);
    try {
      await api.redrawGroup(groupId, adminToken);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Redraw failed.');
    } finally {
      setDrawing(false);
    }
  }

  async function handleInitiateDropout(participantId: string) {
    setError(null);
    try {
      await api.initiateDropout(groupId, participantId, { adminToken });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initiate dropout.');
    }
  }

  async function handleMarkOffline(dropoutId: string) {
    setError(null);
    try {
      await api.blockDropout(
        groupId,
        dropoutId,
        adminToken,
        'Participant offline — no server recovery key exists. Fresh redraw required.'
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to mark repair blocked.');
    }
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-[#e5e2dc] bg-white p-8 text-sm text-[#6b7280]">
        Loading group console...
      </div>
    );
  }

  if (!group) {
    return (
      <div role="alert" className="rounded-lg border border-[#fecaca] bg-[#fef2f2] p-6 text-sm text-[#991b1b]">
        <p>{error || 'Group not found.'}</p>
        <a
          href="/"
          className="mt-3 inline-block rounded border border-[#991b1b] bg-white px-3 py-1.5 text-xs font-medium text-[#991b1b] hover:bg-[#fef2f2]"
        >
          Create a New Group
        </a>
      </div>
    );
  }

  const activeCount = group.participants.filter((p) => p.status === 'ACTIVE').length;

  return (
    <section className="space-y-6">
      <div className="rounded-lg border border-[#e5e2dc] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#e5e2dc] pb-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">{group.name}</h1>
              <span
                className={`rounded border px-2 py-0.5 font-mono text-xs font-medium ${
                  group.status === 'DRAWN'
                    ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#14532d]'
                    : group.status === 'REPAIR_BLOCKED'
                      ? 'border-[#fecaca] bg-[#fef2f2] text-[#991b1b]'
                      : 'border-[#fde68a] bg-[#fffbeb] text-[#92400e]'
                }`}
              >
                {group.status}
              </span>
            </div>
            <p className="mt-1 text-sm text-[#4b5563]">
              Budget: <strong>{group.budget}</strong> · Group ID:{' '}
              <code className="rounded bg-[#f3f0ea] px-1.5 py-0.5 text-xs">{group.groupId}</code>
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={refresh}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#d1cdc4] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] hover:bg-[#f3f0ea]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
            {group.status === 'OPEN' && adminToken && (
              <button
                type="button"
                disabled={drawing || activeCount < 2}
                onClick={handleDraw}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#14532d] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#166534] disabled:opacity-50"
              >
                <Shuffle className="h-3.5 w-3.5" />
                {drawing ? 'Solving & Encrypting...' : 'Run Blind Draw'}
              </button>
            )}
            {group.status === 'REPAIR_BLOCKED' && adminToken && (
              <button
                type="button"
                disabled={drawing || activeCount < 2}
                onClick={handleRedraw}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#991b1b] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#7f1d1d] disabled:opacity-50"
              >
                <Shuffle className="h-3.5 w-3.5" />
                {drawing ? 'Redrawing...' : 'Start Fresh Redraw'}
              </button>
            )}
          </div>
        </div>

        <div className="mt-4">
          <p className="text-xs font-medium text-[#4b5563]">Shareable Participant Join Link</p>
          <div className="mt-1.5 flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              readOnly
              aria-label="Shareable join link"
              value={joinUrl}
              className="flex-1 rounded-md border border-[#d1cdc4] bg-[#faf8f5] px-3 py-1.5 font-mono text-xs text-[#374151]"
            />
            <button
              type="button"
              onClick={copyLink}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#d1cdc4] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] hover:bg-[#f3f0ea]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#14532d]" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy Link'}
            </button>
            {group.status === 'OPEN' && (
              <button
                type="button"
                onClick={() => onOpenJoin(groupId, inviteToken)}
                className="inline-flex items-center justify-center rounded-md border border-[#14532d] px-3 py-1.5 text-xs font-medium text-[#14532d] hover:bg-[#f0fdf4]"
              >
                Open Join View
              </button>
            )}
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#991b1b]">
          {error}
        </div>
      )}

      {group.status === 'REPAIR_BLOCKED' && (
        <div role="alert" className="rounded-md border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-xs text-[#991b1b]">
          <strong>REPAIR_BLOCKED:</strong> Cooperative handoff could not complete (dropped
          participant offline or policy conflict). Because the server holds zero graph keys, a fresh
          redraw is required.
        </div>
      )}

      {group.handoffs.length > 0 && (
        <div className="rounded-lg border border-[#e5e2dc] bg-white p-5">
          <h2 className="text-sm font-semibold text-[#111827]">Cooperative Handoff Queue</h2>
          <ul className="mt-3 space-y-2">
            {group.handoffs.map((h) => {
              const droppedName =
                group.participants.find((p) => p.participantId === h.dropoutId)?.displayName ??
                h.dropoutId;
              return (
                <li
                  key={h.dropoutId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#e5e2dc] bg-[#faf8f5] px-3 py-2 text-xs"
                >
                  <div>
                    <strong>{droppedName}</strong> · Handoff State:{' '}
                    <code className="font-mono font-medium">{h.state}</code>
                    {h.predecessorId && (
                      <span className="ml-2 text-[#4b5563]">
                        (Claimed by <code>{h.predecessorId}</code>)
                      </span>
                    )}
                    {h.reason && <p className="mt-1 text-[#991b1b]">{h.reason}</p>}
                  </div>
                  {(h.state === 'PENDING_CLAIM' || h.state === 'CLAIMED') && (
                    <button
                      type="button"
                      onClick={() => handleMarkOffline(h.dropoutId)}
                      className="inline-flex items-center gap-1 rounded border border-[#fecaca] bg-white px-2.5 py-1 text-xs font-medium text-[#991b1b] hover:bg-[#fef2f2]"
                    >
                      <WifiOff className="h-3 w-3" />
                      Simulate Offline (REPAIR_BLOCKED)
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="rounded-lg border border-[#e5e2dc] bg-white p-6">
        <h2 className="text-base font-semibold text-[#111827]">
          Participants ({group.participants.length})
        </h2>
        {group.participants.length === 0 ? (
          <p className="mt-3 text-sm text-[#6b7280]">
            No participants have joined yet. Share the invite link above to collect public keys.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[#e5e2dc] text-xs text-[#6b7280]">
                  <th className="py-2 pr-4 font-medium">Name</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 font-medium">Envelope</th>
                  <th className="py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f3f0ea]">
                {group.participants.map((p) => (
                  <tr key={p.participantId}>
                    <td className="py-2.5 pr-4 font-medium text-[#111827]">{p.displayName}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs">
                      <span
                        className={
                          p.status === 'ACTIVE'
                            ? 'text-[#14532d]'
                            : p.status === 'DROPOUT_PENDING'
                              ? 'text-[#92400e]'
                              : 'text-[#991b1b]'
                        }
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-[#4b5563]">
                      {p.hasEnvelope ? `Ciphertext (v${p.envelopeVersion})` : 'Cleared / Pending'}
                    </td>
                    <td className="py-2.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenReveal(groupId, p.participantId)}
                          className="rounded border border-[#d1cdc4] px-2.5 py-1 text-xs font-medium text-[#111827] hover:bg-[#f3f0ea]"
                        >
                          Reveal Page
                        </button>
                        {group.status === 'DRAWN' && p.status === 'ACTIVE' && activeCount > 2 && (
                          <button
                            type="button"
                            onClick={() => handleInitiateDropout(p.participantId)}
                            className="inline-flex items-center gap-1 rounded border border-[#fecaca] px-2.5 py-1 text-xs font-medium text-[#991b1b] hover:bg-[#fef2f2]"
                          >
                            <UserMinus className="h-3 w-3" />
                            Initiate Dropout
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
