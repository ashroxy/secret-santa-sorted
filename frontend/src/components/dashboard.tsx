import { useEffect, useState, type ReactNode } from "react";
import { Check, CloudDownload, CloudUpload, Eye, EyeOff, Fingerprint, Gift, KeyRound, Lock, Mail, RefreshCw, ShieldCheck, Wrench, X } from "lucide-react";
import {
  base64ToBytes,
  decryptEnvelope,
  encryptEnvelope,
  sha256Hex,
  signData,
  unwrapKeyBundleWithPassphrase,
  unwrapKeyBundleWithPrf,
  wrapKeyBundleWithPassphrase,
  wrapKeyBundleWithPrf,
  type EncryptedEnvelope,
  type EncryptedEnvelopePayload,
  type ParticipantKeyBundle,
} from "@sss/core";
import { api, type EnvelopeResponse, type GroupDetailsResponse, type GroupParticipantSummary } from "../api";
import { createPasskeyPrfSecret, getPasskeyPrfSecret, isWebAuthnAvailable } from "../passkey";
import { deleteKeyBundleAsync, getKeyFingerprint, loadKeyBundle, saveKeyBundle } from "../vault";
import * as E from "../lib/engine";
import * as C from "../lib/crypto";
import {
  Banner,
  ConfirmButton,
  CopyButton,
  EmptyState,
  Reveal,
  Spinner,
  Stepper,
  TileHead,
  prefersReducedMotion,
  type Ctx,
  type DemoCtx,
  type Note,
} from "./ui";
import { cn } from "../utils/cn";

function removeKeyBundle(groupId: string, participantId: string): void {
  void deleteKeyBundleAsync(groupId, participantId);
}

/* ------------------------------- key vault (real) ------------------------------ */

export function VaultCard({
  groupId,
  participant,
  ctx,
}: {
  groupId: string;
  participant: GroupParticipantSummary;
  ctx: Ctx;
}) {
  const bundle = loadKeyBundle(groupId, participant.participantId);
  const rawBundle = bundle ? JSON.stringify(bundle) : "";
  const [fp, setFp] = useState("");
  const [show, setShow] = useState(false);
  const [pass, setPass] = useState("");
  const [backup, setBackup] = useState("");
  const [restoreBlob, setRestoreBlob] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [rawKey, setRawKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    let alive = true;
    getKeyFingerprint(participant.encPublicKey).then((val) => {
      if (alive) setFp(val);
    });
    return () => {
      alive = false;
    };
  }, [participant.encPublicKey]);

  const acceptBundle = (candidate: ParticipantKeyBundle, okText: string) => {
    if (candidate.encPublicKeySpki !== participant.encPublicKey) {
      setNote({ kind: "warn", text: "That key's public key doesn't match this member, so it wasn't imported." });
      return;
    }
    saveKeyBundle(groupId, participant.participantId, candidate);
    ctx.bumpVault();
    setRestoreBlob("");
    setRestorePass("");
    setRawKey("");
    setNote({ kind: "ok", text: okText });
    ctx.toast("Key restored on this device");
  };

  const makeBackup = async () => {
    if (!bundle || pass.length < 4) return;
    setBusy(true);
    setNote(null);
    try {
      const wrapped = await wrapKeyBundleWithPassphrase(bundle, pass, `${groupId}:${participant.participantId}`);
      const cipherHash = await sha256Hex(wrapped.aead.ciphertextB64);
      const signature = await signData(
        bundle.signPrivateKeyPkcs8,
        `VAULT_SAVE|${groupId}|${participant.participantId}|${cipherHash}`
      );
      await api.saveVault(groupId, {
        participantId: participant.participantId,
        wrappedVault: wrapped,
        signature,
      });
      setBackup(JSON.stringify(wrapped));
      setNote({
        kind: "ok",
        text: "Backup locked with your passphrase (PBKDF2 + AES-GCM) and saved to Cloud Vault. Without your passphrase it is unreadable.",
      });
      ctx.toast("Cloud Vault backup saved");
    } catch (e) {
      setNote({ kind: "warn", text: e instanceof Error ? e.message : "Failed to save Cloud Vault backup." });
    }
    setBusy(false);
  };

  const restoreFromCloud = async () => {
    setBusy(true);
    setNote(null);
    try {
      const { wrappedVault } = await api.getVault(groupId, participant.participantId);
      if (wrappedVault.wrapKind === "webauthn-prf") {
        if (!wrappedVault.credentialId) {
          throw new Error("Missing Passkey credential ID in Cloud Vault.");
        }
        const prfOutput = await getPasskeyPrfSecret(wrappedVault.credentialId);
        const restored = await unwrapKeyBundleWithPrf(wrappedVault, prfOutput);
        acceptBundle(restored, "Key unlocked via Passkey hardware PRF. Your envelope opens on this device again.");
      } else {
        if (!restorePass) {
          setNote({ kind: "warn", text: "Enter your passphrase to unlock this Cloud Vault backup." });
          setBusy(false);
          return;
        }
        const restored = await unwrapKeyBundleWithPassphrase(wrappedVault, restorePass);
        acceptBundle(restored, "Key restored from Cloud Vault. Your envelope opens on this device again.");
      }
    } catch (e) {
      setNote({
        kind: "warn",
        text: e instanceof Error ? e.message : "Couldn't unlock Cloud Vault — wrong passphrase or no backup saved.",
      });
    }
    setBusy(false);
  };

  const lockWithPasskey = async () => {
    if (!bundle) return;
    setBusy(true);
    setNote(null);
    try {
      const vaultId = `${groupId}:${participant.participantId}`;
      const { credentialIdB64, prfOutput } = await createPasskeyPrfSecret(
        participant.displayName,
        participant.participantId
      );
      const wrapped = await wrapKeyBundleWithPrf(bundle, prfOutput, credentialIdB64, vaultId);
      const cipherHash = await sha256Hex(wrapped.aead.ciphertextB64);
      const signature = await signData(
        bundle.signPrivateKeyPkcs8,
        `VAULT_SAVE|${groupId}|${participant.participantId}|${cipherHash}`
      );
      await api.saveVault(groupId, {
        participantId: participant.participantId,
        wrappedVault: wrapped,
        signature,
      });
      setNote({
        kind: "ok",
        text: "Private keys locked with a WebAuthn Passkey (HKDF-SHA-256 + AES-GCM) and saved to Cloud Vault.",
      });
      ctx.toast("Passkey Cloud Vault saved");
    } catch (e) {
      setNote({
        kind: "warn",
        text: e instanceof Error ? e.message : "Passkey PRF is unavailable on this authenticator. Use a passphrase backup.",
      });
    }
    setBusy(false);
  };

  const restoreFromBlob = async () => {
    if (!restoreBlob.trim() || !restorePass) return;
    setBusy(true);
    setNote(null);
    try {
      const wrapped = JSON.parse(restoreBlob.trim());
      const restored = await unwrapKeyBundleWithPassphrase(wrapped, restorePass);
      acceptBundle(restored, "Key restored from your backup. Your envelope opens on this device again.");
    } catch {
      setNote({ kind: "warn", text: "That backup couldn't be opened — wrong passphrase or damaged text." });
    }
    setBusy(false);
  };

  const importRaw = () => {
    try {
      const parsed = JSON.parse(rawKey.trim()) as ParticipantKeyBundle;
      acceptBundle(parsed, "Backup key imported. Your envelope opens on this device again.");
    } catch {
      setNote({ kind: "warn", text: "Invalid backup key JSON." });
    }
  };

  const forget = () => {
    removeKeyBundle(groupId, participant.participantId);
    ctx.bumpVault();
    setShow(false);
    setNote({ kind: "info", text: "Key removed from this device. Restore it below to open your envelope again." });
    ctx.toast("Key removed from this device", "warn");
  };

  return (
    <div className="neu px-6 py-6 sm:px-7">
      <TileHead
        icon={<KeyRound className="h-5 w-5" strokeWidth={2} />}
        title="Your padlock & secret key"
        sub="Minted in this browser (RSA-OAEP + ECDSA P-256). Private keys never leave this device in plaintext."
        aside={fp ? <span className="chip is-accent mono hidden sm:inline-flex">{fp}</span> : undefined}
      />

      {bundle ? (
        <div className="mt-5">
          <div className="flex items-center justify-between gap-3">
            <span className="label !mb-0">Copyable backup key</span>
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              className="flex cursor-pointer items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.12em] text-soft transition-colors hover:text-accent"
              aria-pressed={show}
            >
              {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {show ? "Hide" : "Reveal"}
            </button>
          </div>
          <div className="code mt-2.5 max-h-[92px] overflow-y-auto">
            <span className={cn("secret block", !show && "is-hidden")} aria-hidden={!show}>
              {rawBundle}
            </span>
          </div>
          <div className="mt-3.5 flex flex-wrap items-center gap-3">
            <CopyButton text={rawBundle} label="Copy backup key" onCopied={() => ctx.toast("Backup key copied")} />
            <ConfirmButton
              label="Remove from this device"
              question="Without a backup the key is gone for good."
              confirmLabel="Remove key"
              onConfirm={forget}
              icon={<X className="h-3.5 w-3.5" strokeWidth={2.4} />}
            />
          </div>
        </div>
      ) : (
        <div className="mt-5">
          <Banner kind="warn">
            No key for {participant.displayName} on this device. Restore it below from Cloud Vault, a passphrase-locked
            backup, or a raw backup key.
          </Banner>
        </div>
      )}

      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <div className="neu-inset px-5 py-5">
          <p className="text-[14.5px] font-bold text-ink">Cloud Vault & passphrase backup</p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-soft">
            Encrypts your private keys with a passphrase (PBKDF2 + AES-GCM) and syncs the ciphertext to the server so
            you can restore on another phone or laptop.
          </p>
          <input
            className="field mt-4"
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && bundle && pass.length >= 4 && !busy) {
                e.preventDefault();
                void makeBackup();
              }
            }}
            placeholder="Choose a passphrase (4+ characters)"
            aria-label="Backup passphrase"
          />
          <button
            type="button"
            onClick={makeBackup}
            disabled={!bundle || pass.length < 4 || busy}
            className="btn btn-gold btn-sm mt-3.5 w-full"
          >
            {busy ? <Spinner /> : <CloudUpload className="h-3.5 w-3.5" strokeWidth={2.4} />}
            Save encrypted Cloud Vault
          </button>
          {isWebAuthnAvailable() && (
            <button
              type="button"
              onClick={lockWithPasskey}
              disabled={!bundle || busy}
              className="btn btn-sm mt-2.5 w-full"
            >
              <Fingerprint className="h-3.5 w-3.5" strokeWidth={2.2} />
              Lock with Passkey (WebAuthn PRF)
            </button>
          )}
          {backup && (
            <div className="item-in mt-4">
              <div className="code max-h-[76px] overflow-y-auto">{backup}</div>
              <CopyButton
                text={backup}
                label="Copy backup text"
                onCopied={() => ctx.toast("Backup text copied")}
                className="mt-3 w-full"
              />
            </div>
          )}
        </div>

        <div className="neu-inset px-5 py-5">
          <p className="text-[14.5px] font-bold text-ink">Restore on this device</p>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-soft">
            Unlock your Cloud Vault with your passphrase or Passkey, paste backup text, or import a raw backup key.
          </p>
          <input
            className="field mt-4"
            type="password"
            value={restorePass}
            onChange={(e) => setRestorePass(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !busy) {
                e.preventDefault();
                void restoreFromCloud();
              }
            }}
            placeholder="Passphrase (leave blank for Passkey)"
            aria-label="Restore passphrase"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={restoreFromCloud}
              disabled={busy}
              className="btn btn-sm flex-1"
            >
              <CloudDownload className="h-3.5 w-3.5" strokeWidth={2.4} />
              Restore from Cloud
            </button>
            <button
              type="button"
              onClick={restoreFromBlob}
              disabled={!restoreBlob.trim() || !restorePass || busy}
              className="btn btn-sm flex-1"
            >
              Restore from text
            </button>
          </div>
          <textarea
            className="field mono mt-3 min-h-[54px] text-[11.5px]"
            value={restoreBlob}
            onChange={(e) => setRestoreBlob(e.target.value)}
            placeholder="Optional: paste passphrase-locked backup text"
            aria-label="Backup text"
          />
          <textarea
            className="field mono mt-3 min-h-[52px] text-[11.5px]"
            value={rawKey}
            onChange={(e) => setRawKey(e.target.value)}
            placeholder="Or paste a raw backup key"
            aria-label="Raw backup key"
          />
          <button type="button" onClick={importRaw} disabled={!rawKey.trim()} className="btn btn-sm mt-3 w-full">
            Import backup key
          </button>
        </div>
      </div>

      {note && (
        <div key={note.text} className="mt-5">
          <Banner kind={note.kind}>{note.text}</Banner>
        </div>
      )}
    </div>
  );
}

/* ------------------------------- shared UI ------------------------------ */

export function Quiet({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="neu-inset mt-5 flex items-start gap-3.5 px-5 py-5">
      <span className="mt-0.5 text-soft">{icon}</span>
      <p className="text-[14.5px] leading-relaxed text-soft">{children}</p>
    </div>
  );
}

/* ------------------------------- the match (real) ------------------------------ */

function MatchTile({
  group,
  me,
  env,
  bundle,
}: {
  group: GroupDetailsResponse;
  me: GroupParticipantSummary;
  env: EnvelopeResponse | null;
  bundle: ParticipantKeyBundle | null;
}) {
  const [stage, setStage] = useState<"sealed" | "opening" | "open">("sealed");
  const [match, setMatch] = useState<{ recipientName: string; wishlist: string } | null>(null);
  const [errTick, setErrTick] = useState(0);
  const [showCipher, setShowCipher] = useState(false);
  const hasKey = !!bundle;
  const drawn = group.status !== "OPEN";

  const decodedEnvelope = (() => {
    if (!env?.encryptedEnvelope) return null;
    try {
      const json = new TextDecoder().decode(base64ToBytes(env.encryptedEnvelope));
      return JSON.parse(json) as EncryptedEnvelope;
    } catch {
      return null;
    }
  })();

  useEffect(() => {
    if (!hasKey) {
      setStage("sealed");
      setMatch(null);
    }
  }, [hasKey]);

  const breakSeal = async () => {
    if (stage !== "sealed" || !bundle || !env?.encryptedEnvelope) return;
    try {
      const payload = await decryptEnvelope(bundle.encPrivateKeyPkcs8, env.encryptedEnvelope, {
        roomId: group.groupId,
        giverId: me.participantId,
        edgeVersion: env.envelopeVersion,
        rosterHash: env.rosterHash || group.rosterHash || "",
      });
      setMatch({ recipientName: payload.recipientName, wishlist: payload.wishlist });
      setStage("opening");
      window.setTimeout(() => setStage("open"), prefersReducedMotion() ? 40 : 1150);
    } catch {
      setErrTick((t) => t + 1);
    }
  };

  let body: ReactNode;
  if (!drawn) {
    body = (
      <Quiet icon={<Mail className="h-5 w-5" strokeWidth={1.8} />}>
        The draw hasn't happened yet. Once the organizer starts it, your match arrives here in its own sealed envelope,
        and only your key can open it.
      </Quiet>
    );
  } else if (me.status === "INACTIVE") {
    body = (
      <Quiet icon={<X className="h-5 w-5" strokeWidth={1.8} />}>
        You stepped out of this exchange, so you no longer have a match. The circle carries on without you.
      </Quiet>
    );
  } else if (!env?.encryptedEnvelope) {
    body = (
      <Quiet icon={<Mail className="h-5 w-5" strokeWidth={1.8} />}>
        You don't have a sealed envelope right now. The next draw will seal a new one for you.
      </Quiet>
    );
  } else if (stage === "open" && match) {
    body = (
      <div className="letter mt-5">
        <p className="eyebrow">You are giving to</p>
        <p className="mt-2 font-display text-[34px] font-semibold leading-tight text-ink" aria-label={match.recipientName}>
          {match.recipientName.split("").map((ch, i) =>
            ch === " " ? (
              " "
            ) : (
              <span key={i} aria-hidden="true" className="letter-ch" style={{ animationDelay: `${200 + i * 55}ms` }}>
                {ch}
              </span>
            )
          )}
        </p>
        <div className="neu-inset mt-4 px-4 py-3.5">
          <p className="label !mb-1.5">Their wishlist</p>
          <p className="text-[15px] leading-relaxed text-ink [overflow-wrap:anywhere]">{match.wishlist}</p>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11.5px] leading-relaxed text-soft">
            Budget {group.budget} · envelope v{env.envelopeVersion} · opened with your key only
          </p>
          <button type="button" className="btn btn-sm" onClick={() => setStage("sealed")}>
            <EyeOff className="h-3.5 w-3.5" strokeWidth={2.2} />
            Tuck it back in
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <div className="item-in mt-6">
        <div className={cn("envelope", stage === "opening" && "is-opening")}>
          <div className="envelope-body">
            <svg viewBox="0 0 300 200" preserveAspectRatio="none" aria-hidden="true">
              <path className="fold-d" d="M0 200 L150 100 L300 200" />
              <path className="fold-l" d="M0 202 L150 102 L300 202" />
            </svg>
          </div>
          <div className="envelope-flap">
            <div className="envelope-flap-inner" />
          </div>
          <button
            key={errTick}
            type="button"
            onClick={breakSeal}
            disabled={!hasKey || stage === "opening"}
            className={cn("envelope-seal", errTick > 0 && "is-error")}
            aria-label="Break the seal"
          >
            <span className="seal-half is-l">S</span>
            <span className="seal-half is-r">S</span>
          </button>
        </div>
        <div className="mt-6 flex flex-col items-center gap-3 text-center">
          <button type="button" onClick={breakSeal} disabled={!hasKey || stage === "opening"} className="btn btn-gold">
            {stage === "opening" ? <Spinner /> : <Lock className="h-4 w-4" strokeWidth={2.4} />}
            {stage === "opening" ? "Breaking the seal" : "Break the seal"}
          </button>
          <p className="max-w-[320px] text-[13.5px] leading-relaxed text-soft">
            {hasKey
              ? "Sealed for your eyes only. Breaking it reveals your recipient and their wishlist."
              : "Your key isn't on this device. Restore it in the vault below to open this envelope."}
          </p>
        </div>
        {errTick > 0 && (
          <div key={errTick} className="mt-4">
            <Banner kind="warn">
              This envelope didn't open with the key on this device. Restore your own key in the vault below and try again.
            </Banner>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="neu h-full px-6 py-6 sm:px-7">
      <TileHead
        icon={<Gift className="h-5 w-5" strokeWidth={2} />}
        title="My match"
        sub="One envelope, one key. It opens only with this member's key."
        aside={
          env?.encryptedEnvelope ? (
            <button
              type="button"
              onClick={() => setShowCipher((s) => !s)}
              className="btn btn-sm shrink-0"
              aria-pressed={showCipher}
            >
              <ShieldCheck className="h-3.5 w-3.5" strokeWidth={2.2} />
              {showCipher ? "Hide ciphertext" : "Inspect ciphertext"}
            </button>
          ) : undefined
        }
      />
      {showCipher && decodedEnvelope && (
        <div className="neu-inset item-in mt-4 space-y-2 px-4 py-3.5">
          <p className="label !mb-1">Stored in DynamoDB (unreadable without your private key)</p>
          <p className="mono text-[11px] text-soft">
            alg: {decodedEnvelope.alg} · aadHash: {decodedEnvelope.aadHash.slice(0, 18)}…
          </p>
          <p className="mono text-[11px] text-soft">
            cipherHash: {decodedEnvelope.cipherHash.slice(0, 18)}… · iv: {decodedEnvelope.iv}
          </p>
          <div className="code max-h-[68px] overflow-y-auto text-[10.5px]">{decodedEnvelope.ciphertext}</div>
        </div>
      )}
      {body}
    </div>
  );
}

/* ------------------------------- dashboard (real) ------------------------------ */

export function DashboardView({ ctx }: { ctx: Ctx }) {
  const group = ctx.group;
  const pid = ctx.identity?.kind === "participant" ? ctx.identity.id : undefined;
  const me = group?.participants.find((p) => p.participantId === pid);
  const bundle = group && me ? loadKeyBundle(group.groupId, me.participantId) : null;

  const [env, setEnv] = useState<EnvelopeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [isSanta, setIsSanta] = useState(false);
  const [wishText, setWishText] = useState("");
  const [wishSaved, setWishSaved] = useState(false);

  useEffect(() => {
    if (!group || !me) {
      setWishText("");
      return;
    }
    try {
      setWishText(localStorage.getItem(`sss_wishlist_${group.groupId}_${me.participantId}`) ?? "");
    } catch {
      setWishText("");
    }
  }, [group?.groupId, me?.participantId]);

  useEffect(() => {
    let alive = true;
    if (!group || !me) {
      setEnv(null);
      return;
    }
    api
      .getEnvelope(group.groupId, me.participantId)
      .then((res) => {
        if (alive) setEnv(res);
      })
      .catch(() => {
        if (alive) setEnv(null);
      });
    return () => {
      alive = false;
    };
  }, [group?.groupId, group?.status, group?.version, me?.participantId, me?.envelopeVersion]);

  const activeHandoff = group?.handoffs.find((h) => h.state === "PENDING_CLAIM" || h.state === "CLAIMED") ?? null;

  // Check if my envelope names the member who dropped out
  useEffect(() => {
    let alive = true;
    setIsSanta(false);
    (async () => {
      if (!group || !me || !activeHandoff || activeHandoff.state !== "PENDING_CLAIM" || !bundle || !env?.encryptedEnvelope) {
        return;
      }
      try {
        const payload = await decryptEnvelope(bundle.encPrivateKeyPkcs8, env.encryptedEnvelope, {
          roomId: group.groupId,
          giverId: me.participantId,
          edgeVersion: env.envelopeVersion,
          rosterHash: env.rosterHash || group.rosterHash || "",
        });
        if (alive) setIsSanta(payload.recipientId === activeHandoff.dropoutId);
      } catch {
        if (alive) setIsSanta(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [
    group?.groupId,
    group?.rosterHash,
    me?.participantId,
    activeHandoff?.dropoutId,
    activeHandoff?.state,
    env?.encryptedEnvelope,
    env?.envelopeVersion,
    ctx.vaultTick,
  ]);

  if (!group || !me) {
    return (
      <EmptyState
        eyebrow="Dashboard"
        title="No member selected"
        text="Join an exchange to get your own dashboard, or use “Acting as” in the header to open a member on this device."
      >
        <button type="button" onClick={() => ctx.go("join")} className="btn btn-gold">
          Join with invite
        </button>
        <button type="button" onClick={() => ctx.go("demo")} className="btn">
          Try the demo
        </button>
      </EmptyState>
    );
  }

  const drawn = group.status !== "OPEN";
  const hasKey = !!bundle;
  const droppedName = activeHandoff
    ? group.participants.find((p) => p.participantId === activeHandoff.dropoutId)?.displayName ?? "A member"
    : "";

  const claimStep = async () => {
    if (!bundle || !activeHandoff || !env) return;
    setBusy(true);
    try {
      const signature = await signData(
        bundle.signPrivateKeyPkcs8,
        `HANDOFF_CLAIM|${group.groupId}|${activeHandoff.dropoutId}|${me.participantId}|${env.envelopeVersion}`
      );
      await api.claimHandoff(group.groupId, {
        dropoutId: activeHandoff.dropoutId,
        predecessorId: me.participantId,
        predecessorEdgeVersion: env.envelopeVersion,
        signature,
      });
      await ctx.refreshGroup(group.groupId);
      ctx.toast("Step 1 confirmed: handoff claimed");
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message : "Failed to claim handoff", "warn");
    }
    setBusy(false);
  };

  const fulfillStep = async () => {
    if (!bundle || !activeHandoff || !env?.encryptedEnvelope || !activeHandoff.predecessorId || !activeHandoff.predecessorEncPublicKey) {
      return;
    }
    setBusy(true);
    try {
      const myMatch = await decryptEnvelope(bundle.encPrivateKeyPkcs8, env.encryptedEnvelope, {
        roomId: group.groupId,
        giverId: me.participantId,
        edgeVersion: env.envelopeVersion,
        rosterHash: env.rosterHash || group.rosterHash || "",
      });

      const pred = group.participants.find((p) => p.participantId === activeHandoff.predecessorId);
      const violatesRule =
        myMatch.recipientId === activeHandoff.predecessorId ||
        (pred &&
          group.forbiddenNamePairs.some(
            (fp) =>
              fp.giverName.trim().toLowerCase() === pred.displayName.trim().toLowerCase() &&
              fp.recipientName.trim().toLowerCase() === myMatch.recipientName.trim().toLowerCase()
          ));

      if (violatesRule) {
        await api.fulfillHandoff(group.groupId, {
          dropoutId: activeHandoff.dropoutId,
          violatedForbiddenPair: true,
        });
        await ctx.refreshGroup(group.groupId);
        ctx.toast("Repair paused: splice would violate a do-not-pair rule", "warn");
        setBusy(false);
        return;
      }

      const nextEdgeVersion = (activeHandoff.predecessorEdgeVersion ?? 1) + 1;
      const newPlaintext: EncryptedEnvelopePayload = {
        protocol: "ss-sorted/v1",
        roomId: group.groupId,
        giverId: activeHandoff.predecessorId,
        recipientId: myMatch.recipientId,
        recipientName: myMatch.recipientName,
        wishlist: myMatch.wishlist,
        edgeVersion: nextEdgeVersion,
        drawnAt: new Date().toISOString(),
      };

      const newEncryptedEnvelope = await encryptEnvelope(activeHandoff.predecessorEncPublicKey, newPlaintext, {
        roomId: group.groupId,
        giverId: activeHandoff.predecessorId,
        edgeVersion: nextEdgeVersion,
        rosterHash: env.rosterHash || group.rosterHash || "",
      });
      const cipherHash = await sha256Hex(newEncryptedEnvelope);
      const signature = await signData(
        bundle.signPrivateKeyPkcs8,
        `HANDOFF_FULFILL|${group.groupId}|${activeHandoff.dropoutId}|${activeHandoff.predecessorId}|${cipherHash}`
      );

      await api.fulfillHandoff(group.groupId, {
        dropoutId: activeHandoff.dropoutId,
        newEncryptedEnvelope,
        signature,
      });
      await ctx.refreshGroup(group.groupId);
      ctx.toast("Step 2 complete: new envelope sealed for your Santa");
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message : "Failed to fulfill handoff", "warn");
    }
    setBusy(false);
  };

  let repair: ReactNode = null;
  if (group.status === "REPAIR_BLOCKED") {
    const blocked = group.handoffs.find((h) => h.state === "BLOCKED");
    repair = (
      <Banner kind="warn">
        <strong>REPAIR_BLOCKED.</strong> {blocked?.reason || "Cooperative handoff could not complete."} Nobody was
        silently re-matched. The organizer can run a fresh draw for the remaining active members.
      </Banner>
    );
  } else if (activeHandoff) {
    const mine = activeHandoff.dropoutId === me.participantId;
    repair = (
      <>
        <div className="max-w-[360px]">
          <Stepper steps={["Santa claims", "Member releases"]} current={activeHandoff.state === "PENDING_CLAIM" ? 0 : 1} />
        </div>
        <div className="mt-5">
          {activeHandoff.state === "PENDING_CLAIM" && isSanta && (
            <div className="item-in">
              <p className="text-[14.5px] leading-relaxed text-soft">
                <strong className="text-ink">Step 1 of 2.</strong> The person you were gifting ({droppedName}) dropped
                out. Confirm to claim the cooperative handoff so they can re-seal their recipient for you.
              </p>
              <button type="button" onClick={claimStep} disabled={busy || !hasKey} className="btn btn-gold mt-4">
                {busy ? <Spinner /> : <Check className="h-4 w-4" strokeWidth={2.6} />}
                I confirm — claim handoff
              </button>
            </div>
          )}
          {activeHandoff.state === "PENDING_CLAIM" && !isSanta && (
            <Banner kind="info">
              {droppedName} is stepping out. Waiting for their Santa to confirm step 1 on their own dashboard.
            </Banner>
          )}
          {activeHandoff.state === "CLAIMED" && mine && (
            <div className="item-in">
              <p className="text-[14.5px] leading-relaxed text-soft">
                <strong className="text-ink">Step 2 of 2.</strong> Your Santa claimed the handoff. Confirm to decrypt
                your recipient locally and re-seal it directly for your Santa's public key.
              </p>
              <button type="button" onClick={fulfillStep} disabled={busy || !hasKey} className="btn btn-gold mt-4">
                {busy ? <Spinner /> : <RefreshCw className="h-4 w-4" strokeWidth={2.4} />}
                I confirm — release my recipient
              </button>
              {!hasKey && <p className="mt-3 text-[13.5px] text-soft">Your key isn't on this device. Restore it below first.</p>}
            </div>
          )}
          {activeHandoff.state === "CLAIMED" && !mine && (
            <Banner kind="info">
              Santa confirmed step 1. Waiting for {droppedName} to release and re-seal their recipient.
            </Banner>
          )}
        </div>
      </>
    );
  }

  const statusChip =
    group.status === "REPAIR_BLOCKED" ? (
      <span className="chip is-danger">Repair blocked</span>
    ) : drawn ? (
      <span className="chip is-ok">Circle sealed</span>
    ) : (
      <span className="chip">Awaiting draw</span>
    );

  return (
    <div className="pt-8">
      <div className="item-in flex flex-wrap items-center gap-4">
        <span className="avatar h-14 w-14 rounded-[1.1rem] text-[24px]">
          {me.displayName.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0">
          <p className="eyebrow">My dashboard</p>
          <h2 className="mt-1 font-display text-[30px] font-semibold leading-tight text-ink [overflow-wrap:anywhere] sm:text-[36px]">
            {me.displayName}
          </h2>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2 sm:ml-auto">
          <span className="chip inline-block max-w-[230px] truncate">{group.name}</span>
          <span className="chip is-accent">Budget {group.budget}</span>
          {me.status === "INACTIVE" ? <span className="chip is-danger">Dropped out</span> : statusChip}
        </div>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Reveal>
          <div className="neu h-full px-6 py-6 sm:px-7">
            <TileHead
              icon={<Lock className="h-5 w-5" strokeWidth={2} />}
              title="My wishlist"
              sub={
                drawn
                  ? `Locked now that the draw is sealed (envelope v${me.envelopeVersion} in DynamoDB).`
                  : "Update your wishlist anytime before the draw. Changes are signed with your ECDSA key."
              }
            />
            <textarea
              className="field mt-5 min-h-[120px] resize-y"
              value={wishText}
              onChange={(e) => setWishText(e.target.value)}
              disabled={drawn || !hasKey}
              placeholder={
                drawn
                  ? "Wishlist locked for your Santa."
                  : hasKey
                    ? "Sizes, hobbies, gift ideas"
                    : "Restore your key below to update your wishlist."
              }
              aria-label="My wishlist"
              maxLength={600}
            />
            {!drawn && hasKey && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (!bundle) return;
                  const clean = wishText.trim() || "Surprise me — anything thoughtful.";
                  setBusy(true);
                  try {
                    const wishlistHash = await sha256Hex(clean);
                    const signature = await signData(
                      bundle.signPrivateKeyPkcs8,
                      `WISHLIST_UPDATE|${group.groupId}|${me.participantId}|${wishlistHash}`
                    );
                    await api.updateWishlist(group.groupId, me.participantId, { wishlist: clean, signature });
                    try {
                      localStorage.setItem(`sss_wishlist_${group.groupId}_${me.participantId}`, clean);
                    } catch {
                      /* ignore */
                    }
                    setWishSaved(true);
                    await ctx.refreshGroup(group.groupId);
                    ctx.toast("Wishlist updated & signed");
                    window.setTimeout(() => setWishSaved(false), 1800);
                  } catch (e) {
                    ctx.toast(e instanceof Error ? e.message : "Failed to update wishlist", "warn");
                  }
                  setBusy(false);
                }}
                className="btn btn-sm mt-4"
              >
                {wishSaved ? (
                  <Check key="ok" className="pop h-3.5 w-3.5 text-ok" strokeWidth={3} />
                ) : busy ? (
                  <Spinner />
                ) : (
                  <Lock key="lock" className="h-3.5 w-3.5" strokeWidth={2.4} />
                )}
                {wishSaved ? "Updated" : "Save & sign wishlist"}
              </button>
            )}
          </div>
        </Reveal>

        <Reveal delay={90}>
          <MatchTile
            key={`${me.participantId}:${env?.envelopeVersion ?? 0}:${ctx.vaultTick}`}
            group={group}
            me={me}
            env={env}
            bundle={bundle}
          />
        </Reveal>

        {repair && (
          <Reveal delay={140} className="lg:col-span-2">
            <div className="neu px-6 py-6 sm:px-7">
              <TileHead
                icon={<Wrench className="h-5 w-5" strokeWidth={2} />}
                title="Dropout repair"
                sub="A two-step cooperative handoff fixes one match without restarting the circle."
              />
              <div className="mt-5">{repair}</div>
            </div>
          </Reveal>
        )}

        <Reveal delay={180} className="lg:col-span-2">
          <VaultCard groupId={group.groupId} participant={me} ctx={ctx} />
        </Reveal>
      </div>
    </div>
  );
}


export { DemoDashboardView } from "./dashboardDemo";
