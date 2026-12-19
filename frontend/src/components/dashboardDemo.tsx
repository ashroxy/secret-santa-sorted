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

import { Quiet } from "./dashboard";

/* ------------------------------- demo dashboard (in-memory 5-person demo) ------------------------------ */

function DemoVaultCard({ participant, ctx }: { participant: E.Participant; ctx: DemoCtx }) {
  const { vault, setVault, toast } = ctx;
  const jwk = vault[participant.id];
  const [show, setShow] = useState(false);
  const [pass, setPass] = useState("");
  const [backup, setBackup] = useState("");
  const [restoreBlob, setRestoreBlob] = useState("");
  const [restorePass, setRestorePass] = useState("");
  const [rawKey, setRawKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const accept = async (candidate: string, okText: string) => {
    const fp = (await C.sha256(candidate)).slice(0, 12).toUpperCase();
    if (fp !== participant.fingerprint) {
      setNote({ kind: "warn", text: "That key's fingerprint doesn't match this member, so it wasn't imported." });
      return;
    }
    setVault({ ...vault, [participant.id]: candidate });
    setRestoreBlob("");
    setRestorePass("");
    setRawKey("");
    setNote({ kind: "ok", text: okText });
    toast("Key restored on this device");
  };

  const makeBackup = async () => {
    if (!jwk || pass.length < 4) return;
    setBusy(true);
    const blob = await C.makeCloudBackup(jwk, pass);
    setBackup(blob);
    setBusy(false);
    setNote({ kind: "ok", text: "Backup locked with your passphrase." });
    toast("Passphrase-locked backup created");
  };

  const restore = async () => {
    setBusy(true);
    try {
      const restored = await C.restoreCloudBackup(restoreBlob.trim(), restorePass);
      await accept(restored, "Key restored from your backup.");
    } catch {
      setNote({ kind: "warn", text: "That backup couldn't be opened — wrong passphrase or damaged text." });
    }
    setBusy(false);
  };

  const forget = () => {
    const next = { ...vault };
    delete next[participant.id];
    setVault(next);
    setShow(false);
    setNote({ kind: "info", text: "Key removed from this device. Restore it below to open your envelope again." });
    toast("Key removed from this device", "warn");
  };

  return (
    <div className="neu px-6 py-6 sm:px-7">
      <TileHead
        icon={<KeyRound className="h-5 w-5" strokeWidth={2} />}
        title="Your padlock & secret key"
        sub="Minted in this browser when you joined. It never leaves this device unless you back it up."
        aside={<span className="chip is-accent mono hidden sm:inline-flex">{participant.fingerprint}</span>}
      />
      {jwk ? (
        <div className="mt-5">
          <div className="flex items-center justify-between gap-3">
            <span className="label !mb-0">Copyable backup key</span>
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              className="flex cursor-pointer items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.12em] text-soft transition-colors hover:text-accent"
            >
              {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {show ? "Hide" : "Reveal"}
            </button>
          </div>
          <div className="code mt-2.5 max-h-[92px] overflow-y-auto">
            <span className={cn("secret block", !show && "is-hidden")} aria-hidden={!show}>
              {jwk}
            </span>
          </div>
          <div className="mt-3.5 flex flex-wrap items-center gap-3">
            <CopyButton text={jwk} label="Copy backup key" onCopied={() => toast("Backup key copied")} />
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
          <Banner kind="warn">No key for {participant.name} on this device. Restore it below.</Banner>
        </div>
      )}
      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <div className="neu-inset px-5 py-5">
          <p className="text-[14.5px] font-bold text-ink">Passphrase-locked backup</p>
          <input
            className="field mt-4"
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            placeholder="Choose a passphrase (4+ characters)"
          />
          <button type="button" onClick={makeBackup} disabled={!jwk || pass.length < 4 || busy} className="btn btn-gold btn-sm mt-3.5 w-full">
            {busy ? <Spinner /> : <Lock className="h-3.5 w-3.5" strokeWidth={2.4} />}
            Create encrypted backup
          </button>
          {backup && (
            <div className="item-in mt-4">
              <div className="code max-h-[76px] overflow-y-auto">{backup}</div>
              <CopyButton text={backup} label="Copy backup text" onCopied={() => toast("Backup text copied")} className="mt-3 w-full" />
            </div>
          )}
        </div>
        <div className="neu-inset px-5 py-5">
          <p className="text-[14.5px] font-bold text-ink">Restore on this device</p>
          <textarea className="field mono mt-4 min-h-[62px] text-[11.5px]" value={restoreBlob} onChange={(e) => setRestoreBlob(e.target.value)} placeholder="Paste backup text" />
          <input className="field mt-2.5" type="password" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} placeholder="Passphrase" />
          <button type="button" onClick={restore} disabled={!restoreBlob.trim() || !restorePass || busy} className="btn btn-sm mt-3 w-full">
            Restore from backup
          </button>
          <textarea className="field mono mt-4 min-h-[52px] text-[11.5px]" value={rawKey} onChange={(e) => setRawKey(e.target.value)} placeholder="Or paste a raw backup key" />
          <button type="button" onClick={() => accept(rawKey.trim(), "Backup key imported.")} disabled={!rawKey.trim()} className="btn btn-sm mt-3 w-full">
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

function DemoMatchTile({ ex, me, vault }: { ex: E.Exchange; me: E.Participant; vault: E.Vault }) {
  const [stage, setStage] = useState<"sealed" | "opening" | "open">("sealed");
  const [match, setMatch] = useState<{ recipientName: string; wishlist: string } | null>(null);
  const [errTick, setErrTick] = useState(0);
  const hasKey = !!vault[me.id];
  const drawn = ex.status !== "open";
  const env = me.envelope;

  useEffect(() => {
    if (!hasKey) {
      setStage("sealed");
      setMatch(null);
    }
  }, [hasKey]);

  const breakSeal = async () => {
    if (stage !== "sealed") return;
    const res = await E.unlockMatch(me, vault);
    if (!res) {
      setErrTick((t) => t + 1);
      return;
    }
    setMatch(res);
    setStage("opening");
    window.setTimeout(() => setStage("open"), prefersReducedMotion() ? 40 : 1150);
  };

  let body: ReactNode;
  if (!drawn) {
    body = <Quiet icon={<Mail className="h-5 w-5" strokeWidth={1.8} />}>The draw hasn't happened yet.</Quiet>;
  } else if (me.dropped) {
    body = <Quiet icon={<X className="h-5 w-5" strokeWidth={1.8} />}>You stepped out of this exchange.</Quiet>;
  } else if (!env || env.void) {
    body = <Quiet icon={<Mail className="h-5 w-5" strokeWidth={1.8} />}>You don't have a sealed envelope right now.</Quiet>;
  } else if (stage === "open" && match) {
    body = (
      <div className="letter mt-5">
        <p className="eyebrow">You are giving to</p>
        <p className="mt-2 font-display text-[34px] font-semibold leading-tight text-ink">
          {match.recipientName.split("").map((ch, i) =>
            ch === " " ? " " : <span key={i} aria-hidden="true" className="letter-ch" style={{ animationDelay: `${200 + i * 55}ms` }}>{ch}</span>
          )}
        </p>
        <div className="neu-inset mt-4 px-4 py-3.5">
          <p className="label !mb-1.5">Their wishlist</p>
          <p className="text-[15px] leading-relaxed text-ink [overflow-wrap:anywhere]">{match.wishlist}</p>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11.5px] leading-relaxed text-soft">Budget {ex.budget} · opened with your key only</p>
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
          <div className="envelope-flap"><div className="envelope-flap-inner" /></div>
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
        </div>
        {errTick > 0 && (
          <div key={errTick} className="mt-4">
            <Banner kind="warn">This envelope didn't open with the key on this device.</Banner>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="neu h-full px-6 py-6 sm:px-7">
      <TileHead icon={<Gift className="h-5 w-5" strokeWidth={2} />} title="My match" sub="One envelope, one key." />
      {body}
    </div>
  );
}

export function DemoDashboardView({ ctx, participantId }: { ctx: DemoCtx; participantId: string }) {
  const ex = ctx.exchange;
  const me = ex?.participants.find((p) => p.id === participantId);
  const jwk = me ? ctx.vault[me.id] : undefined;
  const pr = ex?.pendingRepair ?? null;
  const envBlob = me?.envelope?.blob;

  const [wishText, setWishText] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [isSanta, setIsSanta] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!me || !jwk) return;
      try {
        const text = await C.decryptText(await C.importKey(jwk), me.wishlistEnc);
        if (alive) setWishText(text);
      } catch {
        /* ignore */
      }
    })();
    return () => { alive = false; };
  }, [me?.id, jwk]);

  useEffect(() => {
    let alive = true;
    setIsSanta(false);
    (async () => {
      if (!ex || !me || !pr || pr.stage !== "awaiting_santa") return;
      const yes = await E.isSantaOf(ex, me.id, pr.droppedId, ctx.vault);
      if (alive) setIsSanta(yes);
    })();
    return () => { alive = false; };
  }, [pr?.stage, pr?.droppedId, me?.id, envBlob, jwk]);

  if (!ex || !me) return null;
  const drawn = ex.status !== "open";
  const hasKey = !!jwk;
  const droppedName = pr ? ex.participants.find((p) => p.id === pr.droppedId)?.name ?? "A member" : "";

  const saveWishlist = async () => {
    setBusy(true);
    try {
      const next = await E.updateWishlist(ex, me.id, wishText.trim() || "Surprise me — anything thoughtful.", ctx.vault);
      ctx.setExchange(next);
      setSaved(true);
      ctx.toast("Wishlist re-sealed with your key");
      window.setTimeout(() => setSaved(false), 1800);
    } catch {
      ctx.toast("Couldn't re-seal: your key is missing on this device", "warn");
    }
    setBusy(false);
  };

  const release = async () => {
    setBusy(true);
    const res = await E.releaseByDropped(ex, ctx.vault);
    ctx.setExchange(res.ex);
    setBusy(false);
    ctx.toast(res.ok ? "Step 1 confirmed: recipient released" : "Repair paused", res.ok ? "ok" : "warn");
  };

  const takeover = async () => {
    setBusy(true);
    const res = await E.takeoverBySanta(ex, me.id, ctx.vault);
    ctx.setExchange(res.ex);
    setBusy(false);
    ctx.toast(res.ok ? "New envelope sealed for you" : "Repair paused", res.ok ? "ok" : "warn");
  };

  let repair: ReactNode = null;
  if (ex.status === "repair_blocked") {
    repair = <Banner kind="warn"><strong>REPAIR_BLOCKED.</strong> {ex.blockedReason}</Banner>;
  } else if (pr) {
    const mine = pr.droppedId === me.id;
    repair = (
      <>
        <div className="max-w-[360px]">
          <Stepper steps={["Member releases", "Santa confirms"]} current={pr.stage === "awaiting_dropped" ? 0 : 1} />
        </div>
        <div className="mt-5">
          {pr.stage === "awaiting_dropped" && mine && (
            <div className="item-in">
              <p className="text-[14.5px] leading-relaxed text-soft">
                <strong className="text-ink">Step 1 of 2.</strong> Confirm to release your recipient into a sealed handoff.
              </p>
              <button type="button" onClick={release} disabled={busy || !hasKey} className="btn btn-gold mt-4">
                {busy ? <Spinner /> : <Check className="h-4 w-4" strokeWidth={2.6} />}
                I confirm — release my recipient
              </button>
            </div>
          )}
          {pr.stage === "awaiting_dropped" && !mine && <Banner kind="info">{droppedName} needs to confirm step 1.</Banner>}
          {pr.stage === "awaiting_santa" && isSanta && (
            <div className="item-in">
              <p className="text-[14.5px] leading-relaxed text-soft">
                <strong className="text-ink">Step 2 of 2.</strong> Confirm to receive one new sealed envelope.
              </p>
              <button type="button" onClick={takeover} disabled={busy} className="btn btn-gold mt-4">
                {busy ? <Spinner /> : <RefreshCw className="h-4 w-4" strokeWidth={2.4} />}
                I confirm the handoff
              </button>
            </div>
          )}
          {pr.stage === "awaiting_santa" && !isSanta && (
            <Banner kind="info">
              {mine ? "Released — thank you. Your Santa now confirms step 2." : `${droppedName} released their recipient.`}
            </Banner>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="pt-2">
      <div className="item-in flex flex-wrap items-center gap-4">
        <span className="avatar h-14 w-14 rounded-[1.1rem] text-[24px]">{me.name.charAt(0).toUpperCase()}</span>
        <div className="min-w-0">
          <p className="eyebrow">Acting as</p>
          <h2 className="mt-1 font-display text-[30px] font-semibold leading-tight text-ink sm:text-[36px]">{me.name}</h2>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2 sm:ml-auto">
          <span className="chip inline-block max-w-[230px] truncate">{ex.name}</span>
          <span className="chip is-accent">Budget {ex.budget}</span>
          {me.dropped ? <span className="chip is-danger">Dropped out</span> : drawn ? <span className="chip is-ok">Circle sealed</span> : <span className="chip">Awaiting draw</span>}
        </div>
      </div>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Reveal>
          <div className="neu h-full px-6 py-6 sm:px-7">
            <TileHead icon={<Lock className="h-5 w-5" strokeWidth={2} />} title="My sealed wishlist" sub={drawn ? "Locked now that the draw is sealed." : "Encrypted with your key before it is stored."} />
            <textarea className="field mt-5 min-h-[132px] resize-y" value={wishText} onChange={(e) => setWishText(e.target.value)} disabled={drawn || !hasKey} aria-label="My wishlist" />
            {!drawn && hasKey && (
              <button type="button" onClick={saveWishlist} disabled={busy} className="btn btn-sm mt-4">
                {saved ? <Check className="pop h-3.5 w-3.5 text-ok" strokeWidth={3} /> : busy ? <Spinner /> : <Lock className="h-3.5 w-3.5" strokeWidth={2.4} />}
                {saved ? "Sealed" : "Save & re-seal"}
              </button>
            )}
          </div>
        </Reveal>
        <Reveal delay={90}>
          <DemoMatchTile key={`${me.id}:${envBlob ?? "none"}`} ex={ex} me={me} vault={ctx.vault} />
        </Reveal>
        {repair && (
          <Reveal delay={140} className="lg:col-span-2">
            <div className="neu px-6 py-6 sm:px-7">
              <TileHead icon={<Wrench className="h-5 w-5" strokeWidth={2} />} title="Dropout repair" sub="A two-step handoff fixes one match without restarting the circle." />
              <div className="mt-5">{repair}</div>
            </div>
          </Reveal>
        )}
        <Reveal delay={180} className="lg:col-span-2">
          <DemoVaultCard participant={me} ctx={ctx} />
        </Reveal>
      </div>
    </div>
  );
}
