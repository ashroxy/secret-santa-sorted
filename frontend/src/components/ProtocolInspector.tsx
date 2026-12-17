import { useCallback, useEffect, useState } from 'react';
import {
  sha256Hex,
  verifyAuditChain,
  type AuditEvent,
  type AuditVerificationResult,
  type EncryptedEnvelope,
} from '@sss/core';
import { RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api, type GroupDetailsResponse, type GroupParticipantSummary } from '../api';

interface ProtocolInspectorProps {
  groupId: string;
  activeEnvelopeBase64?: string | null;
}

function parseEnvelopePreview(base64?: string | null): EncryptedEnvelope | null {
  if (!base64) return null;
  try {
    return JSON.parse(atob(base64)) as EncryptedEnvelope;
  } catch {
    return null;
  }
}

export function ProtocolInspector({ groupId, activeEnvelopeBase64 }: ProtocolInspectorProps) {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [group, setGroup] = useState<GroupDetailsResponse | null>(null);
  const [participants, setParticipants] = useState<GroupParticipantSummary[]>([]);
  const [verification, setVerification] = useState<AuditVerificationResult | null>(null);
  const [rosterVerified, setRosterVerified] = useState<boolean | null>(null);
  const [forbiddenVerified, setForbiddenVerified] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [auditRes, groupRes] = await Promise.all([
        api.getAuditLog(groupId),
        api.getGroup(groupId),
      ]);
      setEvents(auditRes.events);
      setGroup(groupRes);
      setParticipants(groupRes.participants);

      const pubKeys: Record<string, string> = {};
      for (const p of groupRes.participants) {
        pubKeys[p.participantId] = p.signPublicKey;
      }
      const check = await verifyAuditChain(auditRes.events, pubKeys);
      setVerification(check);

      if (groupRes.rosterHash) {
        const active = groupRes.participants.filter((p) => p.status !== 'INACTIVE');
        const activeIds = active.map((p) => p.participantId).sort();
        const computedRosterHash = await sha256Hex(activeIds.join(','));
        setRosterVerified(computedRosterHash === groupRes.rosterHash);

        if (groupRes.forbiddenHash) {
          const byName = new Map(active.map((p) => [p.displayName.toLowerCase(), p]));
          const resolvedPairs = groupRes.forbiddenNamePairs
            .map((fp) => {
              const g = byName.get(fp.giverName.toLowerCase());
              const r = byName.get(fp.recipientName.toLowerCase());
              return g && r ? { giverId: g.participantId, recipientId: r.participantId } : null;
            })
            .filter((x): x is { giverId: string; recipientId: string } => x !== null);
          const computedForbiddenHash = await sha256Hex(JSON.stringify(resolvedPairs));
          setForbiddenVerified(computedForbiddenHash === groupRes.forbiddenHash);
        } else {
          setForbiddenVerified(null);
        }
      } else {
        setRosterVerified(null);
        setForbiddenVerified(null);
      }
    } catch {
      // Keep last known inspector state if polling fails transiently
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        load();
      }
    }, 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  const envelopePreview = parseEnvelopePreview(activeEnvelopeBase64);
  const activeHandoff = group?.handoffs.find(
    (h) => h.state === 'PENDING_CLAIM' || h.state === 'CLAIMED'
  );

  return (
    <aside
      aria-label="Protocol and Trust Inspector"
      className="space-y-4 rounded-lg border border-[#e5e2dc] bg-white p-5"
    >
      <div className="flex items-center justify-between border-b border-[#e5e2dc] pb-3">
        <div>
          <h2 className="text-sm font-semibold text-[#111827]">Protocol & Trust Inspector</h2>
          <p className="text-xs text-[#6b7280]">Server holds zero graph decryption keys</p>
        </div>
        <button
          type="button"
          onClick={load}
          aria-label="Refresh inspector"
          className="rounded border border-[#d1cdc4] p-1.5 text-[#374151] hover:bg-[#f3f0ea]"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="rounded border border-[#e5e2dc] bg-[#faf8f5] p-3 text-xs">
        <p className="font-medium text-[#111827]">Trust Boundary</p>
        <div className="mt-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[#4b5563]">Browser Key Vault</span>
            <span className="font-mono text-[11px] text-[#14532d]">RSA-OAEP + ECDSA PrivKeys</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#4b5563]">AWS Lambda / DynamoDB</span>
            <span className="font-mono text-[11px] text-[#991b1b]">Ciphertext + Hashes Only</span>
          </div>
          {rosterVerified !== null && (
            <div className="flex items-center justify-between border-t border-[#e5e2dc] pt-1.5">
              <span className="text-[#4b5563]">Client Roster Hash Check</span>
              <span
                className={`font-mono text-[11px] font-medium ${
                  rosterVerified ? 'text-[#14532d]' : 'text-[#991b1b]'
                }`}
              >
                {rosterVerified ? 'Matched' : 'Mismatch'}
              </span>
            </div>
          )}
          {forbiddenVerified !== null && (
            <div className="flex items-center justify-between">
              <span className="text-[#4b5563]">Forbidden Rules Hash</span>
              <span
                className={`font-mono text-[11px] font-medium ${
                  forbiddenVerified ? 'text-[#14532d]' : 'text-[#991b1b]'
                }`}
              >
                {forbiddenVerified ? 'Matched' : 'Mismatch'}
              </span>
            </div>
          )}
        </div>
      </div>

      {group && (
        <div className="rounded border border-[#e5e2dc] bg-[#faf8f5] p-3 text-xs">
          <p className="font-medium text-[#111827]">Protocol State Machine</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
            {(['OPEN', 'DRAWN', 'REPAIR_BLOCKED'] as const).map((st) => (
              <span
                key={st}
                className={`rounded border px-1.5 py-0.5 ${
                  group.status === st
                    ? st === 'REPAIR_BLOCKED'
                      ? 'border-[#991b1b] bg-[#fef2f2] font-semibold text-[#991b1b]'
                      : 'border-[#14532d] bg-[#f0fdf4] font-semibold text-[#14532d]'
                    : 'border-[#e5e2dc] bg-white text-[#9ca3af]'
                }`}
              >
                {st}
              </span>
            ))}
          </div>
          {activeHandoff && (
            <p className="mt-2 font-mono text-[11px] text-[#92400e]">
              Active Handoff: {activeHandoff.state}
            </p>
          )}
        </div>
      )}

      {envelopePreview && (
        <div className="rounded border border-[#e5e2dc] bg-[#faf8f5] p-3 text-xs">
          <p className="font-medium text-[#111827]">Ciphertext Envelope Anatomy</p>
          <dl className="mt-2 space-y-1 font-mono text-[11px] text-[#4b5563]">
            <div className="flex justify-between gap-2">
              <dt>alg:</dt>
              <dd className="truncate">{envelopePreview.alg}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>aadHash:</dt>
              <dd className="truncate">{envelopePreview.aadHash.slice(0, 16)}…</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>cipherHash:</dt>
              <dd className="truncate">{envelopePreview.cipherHash.slice(0, 16)}…</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>iv:</dt>
              <dd className="truncate">{envelopePreview.iv}</dd>
            </div>
          </dl>
        </div>
      )}

      <div>
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-[#111827]">
            SHA-256 Audit Chain ({events.length})
          </span>
          {verification && (
            <span
              className={`inline-flex items-center gap-1 font-mono text-[11px] font-medium ${
                verification.valid ? 'text-[#14532d]' : 'text-[#991b1b]'
              }`}
            >
              {verification.valid ? (
                <ShieldCheck className="h-3.5 w-3.5" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" />
              )}
              {verification.valid ? `Verified (${verification.checkedCount})` : 'Tampered'}
            </span>
          )}
        </div>

        {loading ? (
          <p className="mt-2 text-xs text-[#6b7280]">Verifying hash chain...</p>
        ) : (
          <ol className="mt-2 max-h-64 space-y-2 overflow-y-auto pr-1">
            {events.map((ev) => {
              const actorName =
                participants.find((p) => p.participantId === ev.actorId)?.displayName ?? ev.actorId;
              return (
                <li
                  key={ev.sequence}
                  className="rounded border border-[#e5e2dc] bg-[#faf8f5] p-2 text-[11px]"
                >
                  <div className="flex items-center justify-between font-medium text-[#111827]">
                    <span>
                      #{ev.sequence} {ev.eventType}
                    </span>
                    <span className="font-mono text-[#6b7280]">{actorName}</span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[10px] text-[#6b7280]">
                    hash: {ev.eventHash.slice(0, 18)}…
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </aside>
  );
}
