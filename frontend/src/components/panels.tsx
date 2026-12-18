import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Ban, Check, FlaskConical, Play, RefreshCw, RotateCcw, ScrollText, ShieldCheck, UserMinus, Users, X } from "lucide-react";
import { verifyAuditChain, type AuditEvent } from "@sss/core";
import * as E from "../lib/engine";
import { DemoDashboardView } from "./dashboard";
import {
  Banner,
  ConfirmButton,
  EmptyState,
  Medallion,
  Reveal,
  SealingOverlay,
  SectionHead,
  Segmented,
  Spinner,
  Stepper,
  TileHead,
  prefersReducedMotion,
  type Ctx,
  type DemoCtx,
  type Note,
} from "./ui";
import { cn } from "../utils/cn";

const pad = (n: number) => String(n).padStart(3, "0");

/* ------------------------------ receipt book ---------------------------- */

const ACTION_TONE: Record<string, string> = {
  GROUP_CREATED: "is-accent",
  PARTICIPANT_JOINED: "is-accent",
  DRAW_COMPLETED: "is-ok",
  REDRAW_COMPLETED: "is-ok",
  FRESH_DRAW: "is-ok",
  DROPOUT_INITIATED: "is-danger",
  DROPOUT_REPORTED: "is-danger",
  HANDOFF_CLAIMED: "is-accent",
  HANDOFF_FULFILLED: "is-ok",
  REPAIR_STARTED: "is-accent",
  HANDOFF_RELEASED: "is-accent",
  MATCH_REPAIRED: "is-ok",
  REPAIR_BLOCKED: "is-danger",
  VAULT_SAVED: "is-accent",
};

interface ReceiptItem {
  seq: number;
  ts: string | number;
  actor: string;
  action: string;
  detail: string;
  prevHash: string;
  hash: string;
}

export function InspectorView({
  ctx,
  demoCtx,
  embedded = false,
  note,
}: {
  ctx?: Ctx;
  demoCtx?: DemoCtx;
  embedded?: boolean;
  note?: string;
}) {
  const realGroup = ctx?.group ?? null;
  const realEvents = ctx?.auditEvents ?? [];
  const demoEx = demoCtx?.exchange ?? null;
  const isReal = !!realGroup && realEvents.length > 0;

  const [tamper, setTamper] = useState<number | null>(null);
  const [results, setResults] = useState<boolean[] | null>(null);
  const [checked, setChecked] = useState(0);
  const [run, setRun] = useState(0);

  const items: ReceiptItem[] = useMemo(() => {
    if (isReal) {
      return realEvents.map((ev, i) => ({
        seq: ev.sequence,
        ts: ev.createdAt,
        actor: ev.actorId,
        action: ev.eventType,
        detail:
          tamper === i
            ? `${ev.payloadHash} (edited after the fact)`
            : `Payload ${ev.payloadHash.slice(0, 18)}…`,
        prevHash: ev.prevHash,
        hash: ev.eventHash,
      }));
    }
    const base = demoEx?.log ?? [];
    return base.map((e, i) => ({
      seq: e.seq,
      ts: e.ts,
      actor: e.actor,
      action: e.action,
      detail: tamper === i ? `${e.detail} (edited after the fact)` : e.detail,
      prevHash: e.prevHash,
      hash: e.hash,
    }));
  }, [isReal, realEvents, demoEx?.log, tamper]);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    setResults(null);
    setChecked(0);

    const runVerify = async (): Promise<boolean[]> => {
      if (isReal) {
        const publicKeysByActor = Object.fromEntries(
          (realGroup?.participants ?? []).map((p) => [p.participantId, p.signPublicKey])
        );
        const tamperedEvents: AuditEvent[] = realEvents.map((ev, i) =>
          tamper === i ? { ...ev, payloadHash: `${ev.payloadHash}-tampered` } : ev
        );
        const res = await verifyAuditChain(tamperedEvents, publicKeysByActor);
        if (res.valid) return tamperedEvents.map(() => true);
        const idx = res.brokenAtSequence !== undefined
          ? tamperedEvents.findIndex((e) => e.sequence === res.brokenAtSequence)
          : 0;
        const brokenIdx = idx >= 0 ? idx : 0;
        return tamperedEvents.map((_, i) => i < brokenIdx);
      }
      const base = demoEx?.log ?? [];
      const tamperedLog = base.map((e, i) =>
        tamper === i ? { ...e, detail: `${e.detail} (edited after the fact)` } : e
      );
      return E.verifyChain(tamperedLog);
    };

    runVerify().then((r) => {
      if (!alive) return;
      setResults(r);
      if (prefersReducedMotion() || r.length === 0) {
        setChecked(r.length);
        return;
      }
      let i = 0;
      timer = window.setInterval(() => {
        i += 1;
        setChecked(i);
        if (i >= r.length) window.clearInterval(timer);
      }, Math.max(28, Math.min(75, 1400 / r.length)));
    });
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [isReal, realEvents, demoEx?.log, tamper, run]);

  const titleName = isReal ? realGroup.name : demoEx?.name;
  const go = ctx?.go ?? demoCtx?.go ?? (() => {});

  if (!isReal && !demoEx) {
    return (
      <EmptyState
        eyebrow="Protocol inspector"
        title="Nothing to inspect yet"
        text="Create an exchange or open the demo. Every action lands in the receipt book the moment it happens."
      >
        <button type="button" onClick={() => go("create")} className="btn btn-gold">
          Create an exchange
        </button>
        <button type="button" onClick={() => go("demo")} className="btn">
          Open the demo
        </button>
      </EmptyState>
    );
  }

  const total = items.length;
  const verifying = !results || checked < total;
  const firstBroken = results ? results.indexOf(false) : -1;
  const intact = !verifying && firstBroken === -1;
  const headline = verifying
    ? `Verifying ${Math.min(checked, total)} of ${total}`
    : intact
      ? "Chain verified — intact"
      : `Chain broken at entry #${pad(firstBroken)}`;

  return (
    <div className={embedded ? "" : "pt-8"}>
      {!embedded && (
        <SectionHead
          eyebrow="Protocol inspector"
          title="The receipt book"
          sub="A live, tamper-evident history of every action: group created, who joined, draw completed, dropout repaired. Each entry is hash-chained to the one before it. Entries never name who drew whom."
        />
      )}
      {note && (
        <div className="mt-5">
          <Banner kind="info">{note}</Banner>
        </div>
      )}

      <div className={cn("neu px-6 py-6 sm:px-7", embedded ? "" : "mt-8")}>
        <TileHead
          icon={
            verifying ? (
              <Spinner />
            ) : intact ? (
              <ShieldCheck key="ok" className="pop h-5 w-5 text-ok" strokeWidth={2} />
            ) : (
              <X key="bad" className="pop h-5 w-5 text-danger" strokeWidth={2.4} />
            )
          }
          title={headline}
          sub={
            isReal
              ? `${titleName} · ${total} entries · SHA-256 hash chain + ECDSA P-256 signatures`
              : `${titleName} · ${total} entries · SHA-256 hash chain anchored at genesis`
          }
        />
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => setRun((r) => r + 1)} className="btn btn-sm">
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={2.4} />
            Re-verify chain
          </button>
          <button
            type="button"
            onClick={() => setTamper(tamper === null ? Math.min(Math.max(1, Math.floor(total / 2)), total - 1) : null)}
            className={cn("btn btn-sm", tamper !== null && "is-pressed")}
            aria-pressed={tamper !== null}
          >
            <FlaskConical className="h-3.5 w-3.5" strokeWidth={2.2} />
            {tamper === null ? "Tamper test" : "Restore original"}
          </button>
          <p className="text-[13.5px] leading-relaxed text-soft">
            {tamper === null
              ? "The tamper test edits one entry in this view only, so you can watch verification catch it."
              : `Entry #${pad(tamper)} was edited in this view. Nothing was saved.`}
          </p>
        </div>
      </div>

      <ol className="mt-7">
        {items.map((e, i) => {
          const seen = !!results && i < checked;
          const state = !seen ? "checking" : firstBroken === -1 || i < firstBroken ? "ok" : i === firstBroken ? "bad" : "after";
          return (
            <li key={e.seq} className="grid grid-cols-[20px_1fr] gap-3 sm:grid-cols-[28px_1fr] sm:gap-4">
              <div className={cn("rail", i === total - 1 && "is-last")} aria-hidden="true">
                <span className={cn("rail-node", state === "ok" && "is-ok", (state === "bad" || state === "after") && "is-bad")} />
              </div>
              <div className="neu-sm item-in mb-4 min-w-0 px-5 py-4" style={{ animationDelay: `${Math.min(i * 45, 500)}ms` }}>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="mono text-[11px] font-bold text-soft">#{pad(e.seq)}</span>
                  <span className={cn("chip", ACTION_TONE[e.action])}>{e.action.replace(/_/g, " ")}</span>
                  <span className="ml-auto">
                    {state === "checking" && <span className="chip">checking</span>}
                    {state === "ok" && (
                      <span className="chip is-ok">
                        <Check className="pop h-3 w-3" strokeWidth={3.2} />
                        verified
                      </span>
                    )}
                    {state === "bad" && (
                      <span className="chip is-danger">
                        <X className="pop h-3 w-3" strokeWidth={3.2} />
                        broken
                      </span>
                    )}
                    {state === "after" && <span className="chip is-danger">untrusted</span>}
                  </span>
                </div>
                <p className="mt-2.5 text-[15px] leading-relaxed text-ink">{e.detail}</p>
                <p className="mt-1.5 text-[11.5px] text-soft">
                  {e.actor} · {new Date(e.ts).toLocaleString()}
                </p>
                <p className="mono mt-1 text-[10.5px] text-faint">
                  hash {e.hash.slice(0, 20)}… · prev {e.prevHash.slice(0, 14)}
                  {e.prevHash.length > 14 ? "…" : ""}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* --------------------------------- demo --------------------------------- */

const GUIDE = ["Draw", "Open", "Dropout", "Repair", "Verify"];

export function DemoView({ ctx }: { ctx: DemoCtx }) {
  const ex = ctx.exchange;
  const vault = ctx.vault;
  const [personaId, setPersonaId] = useState<string | null>(null);
  const [tab, setTab] = useState<"people" | "receipts">("people");
  const [busy, setBusy] = useState(false);
  // a notice belongs to the state it was written for; `at` is the receipt count at that moment
  const [note, setNote] = useState<(Note & { at: number }) | null>(null);
  const [dropId, setDropId] = useState("");
  const [reach, setReach] = useState<"reachable" | "offline">("reachable");
  const [ceremony, setCeremony] = useState<E.ActionResult | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const building = useRef(false);

  const build = async () => {
    building.current = true;
    const { ex: demo, vault: v } = await E.buildDemo();
    ctx.setVault(v);
    ctx.setExchange(demo);
    setPersonaId(demo.participants[0].id);
    setNote(null);
    setDropId("");
    setTab("people");
    setBusy(false);
    building.current = false;
  };

  useEffect(() => {
    if (!ex && !building.current) void build();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ex]);

  // which persona has a repair step waiting (the demo holds every key, so it can tell)
  const stage = ex?.pendingRepair?.stage;
  const droppedId = ex?.pendingRepair?.droppedId;
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!ex || !stage || !droppedId) {
        setActionId(null);
        return;
      }
      if (stage === "awaiting_dropped") {
        setActionId(droppedId);
        return;
      }
      const santa = await E.findPendingSanta(ex, vault);
      if (alive) setActionId(santa);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, droppedId]);

  if (!ex) {
    return (
      <div className="flex flex-col items-center pt-24 text-center">
        <Medallion size={96} fast />
        <p className="eyebrow mt-8">Preparing the demo</p>
        <p className="mt-3 font-display text-[24px] font-semibold text-ink">Five members are sealing their wishlists</p>
      </div>
    );
  }

  const nameOf = (id: string | null | undefined) => ex.participants.find((p) => p.id === id)?.name ?? "A member";
  const persona = ex.participants.find((p) => p.id === personaId) ?? ex.participants[0];
  const pr = ex.pendingRepair;
  const anyDropped = ex.participants.some((p) => p.dropped);
  const active = ex.participants.filter((p) => !p.dropped);
  const step = ex.status === "open" ? 0 : pr || ex.status === "repair_blocked" ? 3 : anyDropped ? 4 : 1;
  const lastSeal = [...ex.log].reverse().find((e) => e.action === "MATCH_REPAIRED" || e.action === "FRESH_DRAW")?.action;
  const liveNote = note && note.at === ex.log.length ? note : null;

  let guide: { title: string; text: string };
  if (ex.status === "open") {
    guide = {
      title: "Run the blind draw",
      text: "Five members have joined and sealed their wishlists. The draw builds one circle, seals five envelopes and erases the master list.",
    };
  } else if (ex.status === "repair_blocked") {
    guide = {
      title: "Repair blocked — run a fresh draw",
      text: "Nobody was silently re-matched. A fresh draw seals a new circle for the remaining active members.",
    };
  } else if (pr?.stage === "awaiting_dropped") {
    guide = {
      title: `Step 1 of 2 — ${nameOf(pr.droppedId)} releases their recipient`,
      text: `Act as ${nameOf(pr.droppedId)} and confirm in the repair tile below.`,
    };
  } else if (pr?.stage === "awaiting_santa") {
    guide = {
      title: "Step 2 of 2 — their Santa confirms",
      text: "The pulsing tile is the Santa. Act as them, confirm the handoff, then break their new seal.",
    };
  } else if (anyDropped && lastSeal === "FRESH_DRAW") {
    guide = {
      title: "Fresh circle sealed — check the receipt book",
      text: "Every remaining member has a new envelope and the earlier ones are void. Open them, verify the receipts, or simulate another dropout.",
    };
  } else if (anyDropped) {
    guide = {
      title: "Repaired — check the receipt book",
      text: "Only one envelope changed. Open the receipt book to verify every step, or simulate another dropout.",
    };
  } else {
    guide = {
      title: "Open envelopes, then simulate a dropout",
      text: "Pick a member below and break their seal. Each envelope opens only with its own key. When you're ready, make someone drop out.",
    };
  }

  const draw = async (variant: "normal" | "impossible") => {
    setBusy(true);
    setNote(null);
    let target = ex;
    if (variant === "impossible" && active[0]) {
      // one member forbidden from drawing everyone else: no circle can exist
      const extra = ex.participants.filter((p) => p.id !== active[0].id).map((p) => [active[0].id, p.id] as [string, string]);
      target = { ...ex, exclusions: [...ex.exclusions, ...extra] };
    }
    const res = await E.runDraw(target, vault, ex.status !== "open");
    setCeremony(variant === "impossible" ? { ...res, ex } : res);
  };

  const finishCeremony = () => {
    const res = ceremony;
    setCeremony(null);
    setBusy(false);
    if (!res) return;
    if (res.ok) {
      ctx.setExchange(res.ex);
      setNote({
        kind: "ok",
        text: "Circle sealed and the master list erased. Switch between members below and break each seal.",
        at: res.ex.log.length,
      });
      ctx.toast("Circle sealed · master list erased");
    } else {
      setNote({ kind: "warn", text: res.reason ?? "The draw could not be completed.", at: ex.log.length });
    }
  };

  const dropout = async () => {
    if (!dropId) return;
    setBusy(true);
    const name = nameOf(dropId);
    const res = await E.reportDropout(ex, dropId, reach === "reachable", vault);
    ctx.setExchange(res.ex);
    setBusy(false);
    setTab("people");
    if (res.ok) {
      setPersonaId(dropId);
      setNote({
        kind: "info",
        text: `${name} is stepping out. You're now acting as ${name} — confirm step 1 in the repair tile below.`,
        at: res.ex.log.length,
      });
    } else {
      setNote(null);
    }
    setDropId("");
  };

  return (
    <div className="pt-8">
      <SectionHead
        eyebrow="One-window demo"
        title={
          <>
            Five people. One window. <span className="gold-text">The whole protocol.</span>
          </>
        }
        sub="Alice, Bob, Carol, Dave and Eve, with sealed wishlists and do-not-pair rules (Alice and Bob mutual, Carol cannot draw Dave). Run the draw, open envelopes, simulate a dropout and verify the receipts — no five devices needed. The demo is separate from any real exchange in this browser."
      />

      {/* guide */}
      <Reveal className="mt-8">
        <div className="neu px-6 py-6 sm:px-7">
          <Stepper steps={GUIDE} current={step} />
          <div key={guide.title} className="item-in mt-6">
            <h3 className="font-display text-[22px] font-semibold leading-snug text-ink">{guide.title}</h3>
            <p className="mt-2 max-w-[640px] text-[14.5px] leading-relaxed text-soft">{guide.text}</p>
          </div>

          <div className="mt-5 flex flex-wrap items-end gap-3">
            {ex.status === "open" && (
              <>
                <button type="button" onClick={() => draw("normal")} disabled={busy} className="btn btn-gold">
                  {busy ? <Spinner /> : <Play className="h-4 w-4" strokeWidth={2.5} />}
                  Run the blind draw
                </button>
                <button type="button" onClick={() => draw("impossible")} disabled={busy} className="btn">
                  <Ban className="h-4 w-4" strokeWidth={2.2} />
                  Try impossible rules
                </button>
              </>
            )}

            {ex.status === "drawn" && !pr && (
              <div className="item-in flex w-full flex-col gap-3 lg:w-auto lg:flex-row lg:items-end">
                <select className="field lg:w-[190px]" value={dropId} onChange={(e) => setDropId(e.target.value)} aria-label="Who drops out">
                  <option value="">Who drops out?</option>
                  {active.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <div className="lg:w-[250px]">
                  <Segmented
                    label="Can the dropped member still confirm?"
                    value={reach}
                    onChange={setReach}
                    options={[
                      { value: "reachable", label: "Reachable" },
                      { value: "offline", label: "Unreachable" },
                    ]}
                  />
                </div>
                <button type="button" onClick={dropout} disabled={busy || !dropId} className="btn">
                  {busy ? <Spinner /> : <UserMinus className="h-4 w-4" strokeWidth={2.2} />}
                  Simulate dropout
                </button>
              </div>
            )}

            {pr && actionId && actionId !== persona.id && (
              <button
                type="button"
                onClick={() => {
                  setPersonaId(actionId);
                  setTab("people");
                }}
                className="btn btn-gold item-in"
              >
                Act as {nameOf(actionId)}
                <ArrowRight className="h-4 w-4" strokeWidth={2.5} />
              </button>
            )}

            {ex.status === "repair_blocked" && (
              <button type="button" onClick={() => draw("normal")} disabled={busy} className="btn btn-gold item-in">
                {busy ? <Spinner /> : <RefreshCw className="h-4 w-4" strokeWidth={2.4} />}
                Run fresh draw for active members
              </button>
            )}

            <button type="button" onClick={build} disabled={busy} className="btn btn-sm lg:ml-auto">
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={2.2} />
              Reset demo
            </button>
          </div>

          {ex.status === "repair_blocked" && (
            <div className="mt-5">
              <Banner kind="warn">
                <strong>REPAIR_BLOCKED.</strong> {ex.blockedReason}
              </Banner>
            </div>
          )}
          {liveNote && (
            <div key={liveNote.text} className="mt-5">
              <Banner kind={liveNote.kind}>{liveNote.text}</Banner>
            </div>
          )}
        </div>
      </Reveal>

      {/* tabs */}
      <Reveal delay={90} className="mt-8">
        <div className="mx-auto max-w-[420px]">
          <Segmented
            label="Demo view"
            value={tab}
            onChange={setTab}
            options={[
              { value: "people", label: "Members" },
              { value: "receipts", label: `Receipt book (${ex.log.length})` },
            ]}
          />
        </div>
      </Reveal>

      {tab === "people" ? (
        <div key="people" className="view">
          <div className="mt-7 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {ex.participants.map((p) => {
              const selected = persona.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPersonaId(p.id)}
                  aria-pressed={selected}
                  className={cn("tile-btn relative flex flex-col gap-3 px-4 py-4", selected && "is-active")}
                >
                  {actionId === p.id && <span className="pulse-dot absolute right-3.5 top-3.5" title="Action waiting" />}
                  <span className="flex items-center gap-3">
                    <span className="avatar">{p.name.charAt(0)}</span>
                    <span className={cn("text-[14px] font-bold", selected ? "text-accent" : "text-ink")}>{p.name}</span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    {p.dropped ? (
                      <span className="chip is-danger">Dropped</span>
                    ) : p.envelope && !p.envelope.void ? (
                      <span className="chip is-ok">Sealed</span>
                    ) : (
                      <span className="chip">Waiting</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          <div className="mt-8">
            <DemoDashboardView key={persona.id} ctx={ctx} participantId={persona.id} />
          </div>
        </div>
      ) : (
        <div key="receipts" className="view mt-7">
          <InspectorView demoCtx={ctx} embedded />
        </div>
      )}

      {ceremony && <SealingOverlay names={active.map((p) => p.name)} outcome={ceremony.ok ? "ok" : "fail"} onDone={finishCeremony} />}
    </div>
  );
}

/* -------------------------------- footer -------------------------------- */

export function Footer({ hasData, onWipe, onInspect }: { hasData: boolean; onWipe: () => void; onInspect: () => void }) {
  return (
    <footer className="w-full px-4 pb-10 sm:px-6 lg:px-10 xl:px-14">
      <div className="neu-inset flex flex-col items-start justify-between gap-5 px-6 py-5 lg:flex-row lg:items-center">
        <p className="max-w-[600px] text-[13.5px] leading-relaxed text-soft">
          Secret Santa, Sorted — The Exchange Protocol. Client-side RSA-OAEP + AES-GCM encryption with AWS Lambda &amp; DynamoDB ciphertext storage.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={onInspect} className="btn btn-sm">
            <ScrollText className="h-3.5 w-3.5" strokeWidth={2.2} />
            Receipt book
          </button>
          {hasData ? (
            <ConfirmButton
              label="Wipe all data"
              question="Deletes the exchange and every key here."
              confirmLabel="Wipe"
              onConfirm={onWipe}
              icon={<RotateCcw className="h-3.5 w-3.5" strokeWidth={2.2} />}
            />
          ) : (
            <span className="chip">
              <Users className="h-3 w-3" strokeWidth={2.4} />
              No exchange stored
            </span>
          )}
        </div>
      </div>
    </footer>
  );
}
