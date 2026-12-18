import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, Check, KeyRound, Link2, Lock, Plus, RefreshCw, RotateCcw, ShieldCheck, UserMinus, UserPlus, Users, Wrench, X } from "lucide-react";
import { generateParticipantKeys } from "@sss/core";
import { api, type ForbiddenPairInput, type GroupParticipantSummary } from "../api";
import { getKeyFingerprint, loadAdminToken, saveAdminToken, saveKeyBundle } from "../vault";
import { VaultCard } from "./dashboard";
import {
  Banner,
  ConfirmButton,
  CopyButton,
  EmptyState,
  Field,
  Reveal,
  SealingOverlay,
  SectionHead,
  Segmented,
  Spinner,
  Stepper,
  TileHead,
  Toggle,
  type Ctx,
  type Note,
} from "./ui";
import { cn } from "../utils/cn";

/* -------------------------------- create -------------------------------- */

const BUDGETS = ["₹300", "₹500", "₹1,000", "₹2,000"];

export function CreateView({ ctx, onWipe }: { ctx: Ctx; onWipe: () => void }) {
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("");
  const [giverName, setGiverName] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [mutual, setMutual] = useState(true);
  const [rules, setRules] = useState<ForbiddenPairInput[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => setErr(""), [name, budget, giverName, recipientName]);

  if (ctx.group && !busy) {
    return (
      <div className="w-full pt-8">
        <SectionHead
          eyebrow="Organizer"
          title="An exchange already lives here"
          sub="One active exchange is tracked in this browser at a time. Open its console, or clear it to start a new one."
        />
        <div className="neu mt-8 px-6 py-6 sm:px-7">
          <p className="font-display text-[24px] font-semibold text-ink">{ctx.group.name}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="chip is-accent">Budget {ctx.group.budget}</span>
            <span className="chip">{ctx.group.participants.length} members</span>
            <span className="chip mono">{ctx.group.groupId}</span>
          </div>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn btn-gold"
              onClick={() => {
                ctx.setIdentity({ kind: "organizer" });
                ctx.go("organizer");
              }}
            >
              Open organizer console
              <ArrowRight className="h-4 w-4" strokeWidth={2.5} />
            </button>
            <ConfirmButton
              label="Clear & start over"
              question="Clears this exchange session and local keys."
              confirmLabel="Clear"
              onConfirm={onWipe}
              icon={<RotateCcw className="h-3.5 w-3.5" strokeWidth={2.2} />}
            />
          </div>
        </div>
      </div>
    );
  }

  const addRule = () => {
    const g = giverName.trim();
    const r = recipientName.trim();
    if (!g || !r || g.toLowerCase() === r.toLowerCase()) {
      setErr("Enter two different names for a do-not-pair rule.");
      return;
    }
    const exists = rules.some(
      (x) =>
        x.giverName.toLowerCase() === g.toLowerCase() &&
        x.recipientName.toLowerCase() === r.toLowerCase()
    );
    if (exists) {
      ctx.toast("That rule is already in the list", "warn");
      return;
    }
    setRules([...rules, { giverName: g, recipientName: r, mutual }]);
    setGiverName("");
    setRecipientName("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (name.trim().length < 2) {
      setErr("Give the exchange a name of at least two characters.");
      return;
    }
    if (!budget.trim()) {
      setErr("Set a gift budget so everyone knows the limit.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const res = await api.createGroup({
        name: name.trim(),
        budget: budget.trim(),
        forbiddenPairs: rules,
      });
      saveAdminToken(res.groupId, res.adminToken);
      ctx.setSession({ groupId: res.groupId, inviteToken: res.inviteToken });
      ctx.setIdentity({ kind: "organizer" });
      await ctx.refreshGroup(res.groupId);
      ctx.toast("Exchange created — save your organizer key");
      ctx.go("organizer");
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Failed to create exchange.");
    }
    setBusy(false);
  };

  return (
    <div className="w-full pt-8">
      <SectionHead
        eyebrow="Organizer"
        title="Create the exchange"
        sub="Name the group, set the gift budget, and add any do-not-pair rules. You'll get a private invite link to share, and an organizer control key to keep to yourself."
      />
      <Reveal className="mt-8">
        <form onSubmit={submit} className="neu space-y-6 px-6 py-7 sm:px-8" noValidate>
          <Field label="Group name">
            <input
              className="field"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="College Hostel Secret Santa"
              maxLength={60}
            />
          </Field>
          <div>
            <Field label="Gift budget">
              <input
                className="field"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                placeholder="₹500"
                maxLength={24}
              />
            </Field>
            <div className="mt-3.5 flex flex-wrap gap-2.5">
              {BUDGETS.map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setBudget(b)}
                  aria-pressed={budget === b}
                  className={cn(
                    "tile-btn rounded-full px-4 py-2 text-[14px] font-bold",
                    budget === b ? "is-active text-accent" : "text-soft"
                  )}
                >
                  {b}
                </button>
              ))}
            </div>
          </div>

          <div className="neu-inset space-y-4 px-5 py-5">
            <div>
              <p className="text-[14.5px] font-bold text-ink">Do-not-pair rules (optional)</p>
              <p className="mt-1 text-[13.5px] leading-relaxed text-soft">
                Prevent specific people from drawing each other (matched by display name when they join).
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                className="field"
                value={giverName}
                onChange={(e) => setGiverName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addRule();
                  }
                }}
                placeholder="Person A (e.g. Alice)"
                aria-label="Person A"
                maxLength={40}
              />
              <input
                className="field"
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addRule();
                  }
                }}
                placeholder="Cannot draw (e.g. Bob)"
                aria-label="Cannot draw"
                maxLength={40}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Toggle checked={mutual} onChange={setMutual} label={mutual ? "Mutual (both ways)" : "One-way only"} />
              <button
                type="button"
                onClick={addRule}
                disabled={!giverName.trim() || !recipientName.trim()}
                className="btn btn-sm"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={2.6} />
                Add rule
              </button>
            </div>
            {rules.length > 0 && (
              <ul className="space-y-2 pt-1">
                {rules.map((r, i) => (
                  <li key={`${r.giverName}-${r.recipientName}-${i}`} className="neu-sm flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="text-[14px] text-ink">
                      <strong>{r.giverName}</strong>{" "}
                      <span className="text-soft">{r.mutual ? "↔ cannot pair with" : "cannot draw"}</span>{" "}
                      <strong>{r.recipientName}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setRules(rules.filter((_, idx) => idx !== i))}
                      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-soft hover:text-danger"
                      aria-label={`Remove rule ${r.giverName} ${r.recipientName}`}
                    >
                      <X className="h-4 w-4" strokeWidth={2.4} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {err && (
            <div key={err}>
              <Banner kind="warn">{err}</Banner>
            </div>
          )}
          <button type="submit" disabled={busy} className="btn btn-gold w-full">
            {busy ? <Spinner /> : <Lock className="h-4 w-4" strokeWidth={2.4} />}
            {busy ? "Creating exchange & minting key" : "Create exchange"}
          </button>
        </form>
      </Reveal>
    </div>
  );
}

/* --------------------------------- join --------------------------------- */

export function JoinView({
  ctx,
  initialGroupId,
  initialInvite,
}: {
  ctx: Ctx;
  initialGroupId: string;
  initialInvite: string;
}) {
  const [groupId, setGroupId] = useState(initialGroupId || ctx.session?.groupId || "");
  const [inviteToken, setInviteToken] = useState(initialInvite || ctx.session?.inviteToken || "");
  const [name, setName] = useState("");
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [joined, setJoined] = useState<{ groupId: string; participant: GroupParticipantSummary } | null>(null);

  useEffect(() => setErr(""), [groupId, inviteToken, name]);

  const group = ctx.group && ctx.group.groupId === groupId.trim() ? ctx.group : null;

  if (joined && ctx.group) {
    const member = ctx.group.participants.find((p) => p.participantId === joined.participant.participantId) ?? joined.participant;
    return (
      <div className="w-full pt-8">
        <SectionHead
          eyebrow="Welcome to the circle"
          title={
            <>
              You're in, <span className="gold-text">{member.displayName}</span>.
            </>
          }
          sub="Your personal RSA-OAEP + ECDSA keypair was just minted in this browser. Back it up now — it is the only way to open your match later."
        />
        <div className="mt-8">
          <VaultCard groupId={joined.groupId} participant={member} ctx={ctx} />
        </div>
        <div className="mt-6 flex flex-col gap-3.5 sm:flex-row">
          <button type="button" onClick={() => ctx.go("dashboard")} className="btn btn-gold flex-1">
            Open my dashboard
            <ArrowRight className="h-4 w-4" strokeWidth={2.5} />
          </button>
          <button
            type="button"
            onClick={() => {
              setJoined(null);
              setName("");
              setWish("");
              setBusy(false);
            }}
            className="btn flex-1"
          >
            <UserPlus className="h-4 w-4" strokeWidth={2.4} />
            Add another member
          </button>
        </div>
      </div>
    );
  }

  if (group && group.status !== "OPEN") {
    return (
      <EmptyState
        eyebrow="Join"
        title="Joining is closed"
        text={`The draw for “${group.name}” is already sealed, so nobody new can enter this circle.`}
      >
        <button type="button" onClick={() => ctx.go("home")} className="btn">
          Back home
        </button>
      </EmptyState>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const targetId = groupId.trim();
    const token = inviteToken.trim();
    const clean = name.trim();
    if (!targetId) {
      setErr("Enter the Group ID from your invite link.");
      return;
    }
    if (!token) {
      setErr("Enter the invite code from your invite link.");
      return;
    }
    if (!clean) {
      setErr("Enter a display name so the circle knows who you are.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const bundle = await generateParticipantKeys();
      const res = await api.joinGroup(targetId, {
        inviteToken: token,
        displayName: clean,
        wishlist: wish.trim() || "Surprise me — anything thoughtful.",
        encPublicKey: bundle.encPublicKeySpki,
        signPublicKey: bundle.signPublicKeySpki,
      });
      saveKeyBundle(targetId, res.participantId, bundle);
      try {
        localStorage.setItem(
          `sss_wishlist_${targetId}_${res.participantId}`,
          wish.trim() || "Surprise me — anything thoughtful."
        );
      } catch {
        /* ignore */
      }
      ctx.setSession({ groupId: targetId, inviteToken: token });
      ctx.setIdentity({ kind: "participant", id: res.participantId });
      const updated = await ctx.refreshGroup(targetId);
      const found = updated?.participants.find((p) => p.participantId === res.participantId) ?? {
        participantId: res.participantId,
        displayName: res.displayName,
        status: "ACTIVE",
        encPublicKey: bundle.encPublicKeySpki,
        signPublicKey: bundle.signPublicKeySpki,
        hasEnvelope: false,
        envelopeVersion: 0,
        joinedAt: new Date().toISOString(),
      };
      ctx.toast("Key minted · joined exchange");
      setJoined({ groupId: targetId, participant: found });
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Failed to join exchange.");
    }
    setBusy(false);
  };

  return (
    <div className="w-full pt-8">
      <SectionHead
        eyebrow="Join the exchange"
        title={group ? `Join “${group.name}”` : "Join an exchange"}
        sub={
          group
            ? `Gift budget ${group.budget}. Your browser generates your own asymmetric keypair and sends only the public key to AWS.`
            : "Paste the Group ID and invite code from your organizer, or open the invite link directly."
        }
      />
      <Reveal className="mt-8">
        <form onSubmit={submit} className="neu space-y-6 px-6 py-7 sm:px-8" noValidate>
          <div className="grid gap-6 sm:grid-cols-2">
            <Field label="Group ID">
              <input
                className="field mono"
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                placeholder="grp_..."
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Invite code">
              <input
                className="field mono"
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                placeholder="inv_..."
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </div>
          <Field label="Display name">
            <input
              className="field"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name (e.g. Alice)"
              maxLength={40}
            />
          </Field>
          <Field
            label="Your private wishlist"
            hint="Sizes, hobbies, gift ideas. Leave it empty and your Santa will see “Surprise me”."
          >
            <textarea
              className="field min-h-[120px] resize-y"
              value={wish}
              onChange={(e) => setWish(e.target.value)}
              placeholder="Size M, loves film photography, anything with dark chocolate"
              maxLength={600}
            />
          </Field>
          {group && group.participants.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11.5px] font-semibold text-soft">Already in the circle</span>
              {group.participants.map((p) => (
                <span key={p.participantId} className="chip">
                  {p.displayName}
                </span>
              ))}
            </div>
          )}
          {err && (
            <div key={err}>
              <Banner kind="warn">{err}</Banner>
            </div>
          )}
          <button type="submit" disabled={busy} className="btn btn-gold w-full">
            {busy ? <Spinner /> : <KeyRound className="h-4 w-4" strokeWidth={2.4} />}
            {busy ? "Minting your keypair" : "Join & seal my wishlist"}
          </button>
        </form>
      </Reveal>
    </div>
  );
}

/* ------------------------------- organizer ------------------------------ */

function MemberFingerprint({ pubKey }: { pubKey: string }) {
  const [fp, setFp] = useState("…");
  useEffect(() => {
    let alive = true;
    getKeyFingerprint(pubKey).then((val) => {
      if (alive) setFp(val);
    });
    return () => {
      alive = false;
    };
  }, [pubKey]);
  return <span className="mono block text-[10px] text-faint">{fp}</span>;
}

export function OrganizerView({ ctx }: { ctx: Ctx }) {
  const group = ctx.group;
  const savedAdminToken = group ? loadAdminToken(group.groupId) : null;
  const [keyInput, setKeyInput] = useState("");
  const [keyErr, setKeyErr] = useState(0);
  const [busy, setBusy] = useState(false);
  const [drawNote, setDrawNote] = useState<Note | null>(null);
  const [ceremony, setCeremony] = useState<{ ok: boolean; reason?: string } | null>(null);
  const [dropId, setDropId] = useState("");
  const [reach, setReach] = useState<"reachable" | "offline">("reachable");
  const [repairNote, setRepairNote] = useState<Note | null>(null);
  const [ruleA, setRuleA] = useState("");
  const [ruleB, setRuleB] = useState("");
  const [ruleMutual, setRuleMutual] = useState(true);

  if (!group) {
    return (
      <EmptyState eyebrow="Organizer" title="No exchange yet" text="Create an exchange first and its console appears here.">
        <button type="button" onClick={() => ctx.go("create")} className="btn btn-gold">
          Create an exchange
        </button>
      </EmptyState>
    );
  }

  const invite = `${location.origin}${location.pathname}?group=${encodeURIComponent(group.groupId)}${
    ctx.session?.inviteToken ? `&invite=${encodeURIComponent(ctx.session.inviteToken)}` : ""
  }`;
  const nameOf = (id: string) => group.participants.find((p) => p.participantId === id)?.displayName ?? "A member";
  const active = group.participants.filter((p) => p.status !== "INACTIVE");
  const activeHandoff = group.handoffs.find((h) => h.state === "PENDING_CLAIM" || h.state === "CLAIMED") ?? null;
  const blockedHandoff = group.handoffs.find((h) => h.state === "BLOCKED") ?? null;

  const launchDraw = async () => {
    if (busy) return;
    const token = keyInput.trim();
    if (!token) {
      setKeyErr((t) => t + 1);
      setDrawNote({ kind: "warn", text: "Enter your organizer control key to start the draw." });
      return;
    }
    setBusy(true);
    setDrawNote(null);
    try {
      if (group.status === "REPAIR_BLOCKED") {
        await api.redrawGroup(group.groupId, token);
      } else {
        await api.drawGroup(group.groupId, token);
      }
      await ctx.refreshGroup(group.groupId);
      setCeremony({ ok: true });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "The draw could not be completed.";
      if (msg.toLowerCase().includes("admin") || msg.toLowerCase().includes("unauthorized")) {
        setKeyErr((t) => t + 1);
      }
      setCeremony({ ok: false, reason: msg });
    }
  };

  const finishCeremony = () => {
    const res = ceremony;
    setCeremony(null);
    setBusy(false);
    if (!res) return;
    if (res.ok) {
      setRepairNote(null);
      setDrawNote({
        kind: "ok",
        text: "Draw complete. Every match is sealed in its own envelope in DynamoDB and plaintext was discarded immediately.",
      });
      ctx.toast("Circle sealed · plaintext discarded");
    } else {
      setDrawNote({ kind: "warn", text: res.reason ?? "The draw could not be completed." });
    }
  };

  const report = async () => {
    if (!dropId || busy) return;
    const token = savedAdminToken || keyInput.trim();
    if (!token) {
      setKeyErr((t) => t + 1);
      setRepairNote({ kind: "warn", text: "Organizer control key is required to report a dropout." });
      return;
    }
    setBusy(true);
    const name = nameOf(dropId);
    try {
      await api.initiateDropout(group.groupId, dropId, { adminToken: token });
      if (reach === "offline") {
        await api.blockDropout(
          group.groupId,
          dropId,
          token,
          `${name} is unreachable / private key offline, so their envelope cannot be opened.`
        );
        await ctx.refreshGroup(group.groupId);
        setRepairNote({
          kind: "warn",
          text: `REPAIR_BLOCKED. ${name}'s private key is offline. Run a fresh draw from the draw tile.`,
        });
      } else {
        await ctx.refreshGroup(group.groupId);
        setRepairNote({
          kind: "info",
          text: `Handoff opened. Step 1: ${name}'s Santa confirms on their dashboard. Step 2: ${name} releases and re-seals their recipient.`,
        });
      }
      setDropId("");
    } catch (error) {
      setRepairNote({ kind: "warn", text: error instanceof Error ? error.message : "Failed to report dropout." });
    }
    setBusy(false);
  };

  const pause = async () => {
    if (!activeHandoff) return;
    const token = savedAdminToken || keyInput.trim();
    if (!token) {
      setRepairNote({ kind: "warn", text: "Organizer control key is required to pause repair." });
      return;
    }
    try {
      await api.blockDropout(
        group.groupId,
        activeHandoff.dropoutId,
        token,
        "The cooperative handoff could not be completed, so the organizer paused it."
      );
      await ctx.refreshGroup(group.groupId);
      setRepairNote({
        kind: "warn",
        text: "Repair paused (REPAIR_BLOCKED). Run a fresh draw for the remaining active members from the draw tile.",
      });
    } catch (error) {
      setRepairNote({ kind: "warn", text: error instanceof Error ? error.message : "Failed to pause repair." });
    }
  };

  const keyField = (
    <div key={keyErr} className={keyErr ? "shake" : undefined}>
      <div className="flex gap-2.5">
        <input
          className="field mono"
          value={keyInput}
          onChange={(e) => setKeyInput(e.target.value)}
          placeholder="Organizer control key"
          aria-label="Organizer control key"
          autoComplete="off"
          spellCheck={false}
        />
        {savedAdminToken && (
          <button type="button" className="btn btn-sm shrink-0" onClick={() => setKeyInput(savedAdminToken)}>
            Use my key
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="pt-8">
      <div className="flex flex-wrap items-end justify-between gap-5">
        <SectionHead eyebrow="Organizer console" title={group.name} />
        <div className="flex flex-wrap gap-2">
          <span className="chip is-accent">Budget {group.budget}</span>
          <span className="chip">{group.participants.length} members</span>
          {group.status === "OPEN" && <span className="chip">Awaiting draw</span>}
          {group.status === "DRAWN" && <span className="chip is-ok">Circle sealed</span>}
          {group.status === "REPAIR_BLOCKED" && <span className="chip is-danger">Repair blocked</span>}
        </div>
      </div>

      <div className="mt-6">
        <Banner kind="info">
          Connected to AWS Lambda &amp; DynamoDB backend. Friends join on their own devices using the invite link, or
          you can use “Acting as” in the header to test local member keys on this device.
        </Banner>
      </div>

      <div className="mt-7 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* invite + key */}
        <Reveal>
          <div className="neu h-full px-6 py-6 sm:px-7">
            <TileHead
              icon={<Link2 className="h-5 w-5" strokeWidth={2} />}
              title="Private invite link"
              sub="Share this with your group. Anyone holding it can join and seal a wishlist. It cannot start the draw."
            />
            <div className="code mt-5">{invite}</div>
            <div className="mt-3.5 flex flex-wrap items-center gap-3">
              <CopyButton text={invite} label="Copy link" onCopied={() => ctx.toast("Invite link copied")} />
              <span className="text-[13.5px] text-soft">
                Group <span className="mono font-bold text-ink">{group.groupId}</span>
              </span>
            </div>

            {savedAdminToken ? (
              <div className="neu-sm neu-glow mt-6 px-5 py-5">
                <p className="flex items-center gap-2 text-[15px] font-bold text-accent">
                  <KeyRound className="h-4 w-4" strokeWidth={2.2} />
                  Your organizer control key
                </p>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-soft">
                  Keep this secret. Only this key can start the draw or pause a blocked repair.
                </p>
                <div className="code mt-3.5 text-[14.5px] font-bold tracking-[0.12em]">{savedAdminToken}</div>
                <CopyButton
                  text={savedAdminToken}
                  label="Copy key"
                  onCopied={() => ctx.toast("Organizer key copied")}
                  className="mt-3.5"
                />
              </div>
            ) : (
              <div className="mt-6">
                <Banner kind="info">
                  Your control key was shown once when you created the exchange. Enter it in the draw tile to start the draw.
                </Banner>
              </div>
            )}
          </div>
        </Reveal>

        {/* members */}
        <Reveal delay={80}>
          <div className="neu h-full px-6 py-6 sm:px-7">
            <TileHead
              icon={<Users className="h-5 w-5" strokeWidth={2} />}
              title="Members"
              sub={
                group.participants.length
                  ? "Each member holds their own keypair. Open one to inspect their dashboard."
                  : undefined
              }
              aside={
                group.status === "OPEN" ? (
                  <button type="button" className="btn btn-sm shrink-0" onClick={() => ctx.go("join")}>
                    <UserPlus className="h-3.5 w-3.5" strokeWidth={2.4} />
                    Add
                  </button>
                ) : undefined
              }
            />
            {group.participants.length === 0 ? (
              <div className="neu-inset mt-5 px-5 py-6 text-center">
                <p className="text-[14.5px] leading-relaxed text-soft">
                  Nobody has joined yet. Share the invite link, or add the first member on this device.
                </p>
              </div>
            ) : (
              <ul className="mt-5 space-y-3">
                {group.participants.map((p) => (
                  <li key={p.participantId} className="neu-sm item-in flex items-center gap-3 px-3.5 py-3">
                    <span className="avatar">{p.displayName.charAt(0).toUpperCase()}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-bold text-ink">{p.displayName}</span>
                      <MemberFingerprint pubKey={p.encPublicKey} />
                    </span>
                    {p.status === "INACTIVE" ? (
                      <span className="chip is-danger">Dropped</span>
                    ) : p.status === "DROPOUT_PENDING" ? (
                      <span className="chip is-accent">Pending</span>
                    ) : p.hasEnvelope ? (
                      <span className="chip is-ok">Sealed</span>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-icon h-9 w-9"
                      aria-label={`Open ${p.displayName}'s dashboard`}
                      title={`Act as ${p.displayName}`}
                      onClick={() => {
                        ctx.setIdentity({ kind: "participant", id: p.participantId });
                        ctx.go("dashboard");
                      }}
                    >
                      <ArrowRight className="h-4 w-4" strokeWidth={2.4} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Reveal>

        {/* rules */}
        <Reveal delay={120}>
          <div className="neu h-full px-6 py-6 sm:px-7">
            <TileHead
              icon={<ShieldCheck className="h-5 w-5" strokeWidth={2} />}
              title="Do-not-pair rules"
              sub={
                group.status === "OPEN"
                  ? "Add or remove exclusions before starting the draw."
                  : "Rules are locked while the circle is sealed."
              }
            />
            {group.status === "OPEN" && (
              <>
                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  <input
                    className="field"
                    value={ruleA}
                    onChange={(e) => setRuleA(e.target.value)}
                    placeholder="Who… (e.g. Alice)"
                    aria-label="Restricted person"
                    maxLength={40}
                  />
                  <input
                    className="field"
                    value={ruleB}
                    onChange={(e) => setRuleB(e.target.value)}
                    placeholder="…cannot draw (e.g. Bob)"
                    aria-label="Excluded recipient"
                    maxLength={40}
                  />
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <Toggle
                    checked={ruleMutual}
                    onChange={setRuleMutual}
                    label={ruleMutual ? "Mutual (both ways)" : "One-way only"}
                  />
                  <button
                    type="button"
                    disabled={busy || !ruleA.trim() || !ruleB.trim() || ruleA.trim().toLowerCase() === ruleB.trim().toLowerCase()}
                    onClick={async () => {
                      const token = savedAdminToken || keyInput.trim();
                      if (!token) {
                        ctx.toast("Enter your organizer control key first", "warn");
                        return;
                      }
                      setBusy(true);
                      try {
                        const nextPairs: ForbiddenPairInput[] = [
                          ...group.forbiddenNamePairs.map((p) => ({
                            giverName: p.giverName,
                            recipientName: p.recipientName,
                            mutual: false,
                          })),
                          { giverName: ruleA.trim(), recipientName: ruleB.trim(), mutual: ruleMutual },
                        ];
                        await api.updateRules(group.groupId, token, nextPairs);
                        await ctx.refreshGroup(group.groupId);
                        setRuleA("");
                        setRuleB("");
                        ctx.toast("Rule added");
                      } catch (err) {
                        ctx.toast(err instanceof Error ? err.message : "Failed to update rules", "warn");
                      }
                      setBusy(false);
                    }}
                    className="btn btn-sm"
                  >
                    <Check className="h-3.5 w-3.5" strokeWidth={2.8} />
                    Add rule
                  </button>
                </div>
              </>
            )}
            {group.forbiddenNamePairs.length === 0 ? (
              <div className="neu-inset mt-5 px-5 py-4">
                <p className="text-[14px] text-soft">No rules set. Anyone may draw anyone except themselves.</p>
              </div>
            ) : (
              <ul className="mt-5 space-y-2.5">
                {group.forbiddenNamePairs.map((pair, i) => (
                  <li key={`${pair.giverName}-${pair.recipientName}-${i}`} className="neu-inset flex items-center justify-between gap-3 px-4 py-2.5">
                    <span className="text-[14px] text-ink">
                      <strong>{pair.giverName}</strong> <span className="text-soft">cannot draw</span>{" "}
                      <strong>{pair.recipientName}</strong>
                    </span>
                    {group.status === "OPEN" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const token = savedAdminToken || keyInput.trim();
                          if (!token) {
                            ctx.toast("Enter your organizer control key first", "warn");
                            return;
                          }
                          setBusy(true);
                          try {
                            const nextPairs = group.forbiddenNamePairs
                              .filter((_, idx) => idx !== i)
                              .map((p) => ({ giverName: p.giverName, recipientName: p.recipientName, mutual: false }));
                            await api.updateRules(group.groupId, token, nextPairs);
                            await ctx.refreshGroup(group.groupId);
                            ctx.toast("Rule removed");
                          } catch (err) {
                            ctx.toast(err instanceof Error ? err.message : "Failed to remove rule", "warn");
                          }
                          setBusy(false);
                        }}
                        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-soft transition-colors hover:text-danger"
                        aria-label={`Remove rule: ${pair.giverName} cannot draw ${pair.recipientName}`}
                      >
                        <X className="h-4 w-4" strokeWidth={2.4} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Reveal>

        {/* draw */}
        <Reveal delay={160}>
          <div className="neu h-full px-6 py-6 sm:px-7">
            <TileHead
              icon={<Lock className="h-5 w-5" strokeWidth={2} />}
              title="The blind draw"
              sub="One circle: nobody draws themselves and no rule is broken. Each match is sealed in its own envelope and plaintext is discarded at once."
            />
            <div className="mt-5 space-y-4">
              {group.status === "OPEN" && (
                <>
                  {keyField}
                  <button
                    type="button"
                    onClick={launchDraw}
                    disabled={busy || active.length < 3}
                    className="btn btn-gold w-full"
                  >
                    {busy ? <Spinner /> : <Lock className="h-4 w-4" strokeWidth={2.4} />}
                    Start the draw
                  </button>
                  {active.length < 3 && (
                    <p className="text-[13.5px] text-soft">At least three members need to join before the draw.</p>
                  )}
                </>
              )}
              {group.status === "DRAWN" && !drawNote && (
                <Banner kind="ok">
                  The circle is sealed. Each active member breaks their own seal from their dashboard.
                </Banner>
              )}
              {group.status === "REPAIR_BLOCKED" && (
                <>
                  <Banner kind="warn">
                    <strong>REPAIR_BLOCKED.</strong> {blockedHandoff?.reason || "Cooperative repair was blocked."} A fresh
                    draw seals a new circle for the {active.length} active members.
                  </Banner>
                  {keyField}
                  <button
                    type="button"
                    onClick={launchDraw}
                    disabled={busy || active.length < 3}
                    className="btn btn-gold w-full"
                  >
                    {busy ? <Spinner /> : <RefreshCw className="h-4 w-4" strokeWidth={2.4} />}
                    Run fresh draw for active members
                  </button>
                </>
              )}
              {drawNote && (
                <div key={drawNote.text}>
                  <Banner kind={drawNote.kind}>{drawNote.text}</Banner>
                </div>
              )}
            </div>
          </div>
        </Reveal>

        {/* repair */}
        <Reveal delay={200} className="lg:col-span-2">
          <div className="neu px-6 py-6 sm:px-7">
            <TileHead
              icon={<Wrench className="h-5 w-5" strokeWidth={2} />}
              title="Dropout repair"
              sub="If someone drops out after the draw, their Santa claims the handoff and the dropped member releases & re-seals their recipient. If unreachable, repair enters REPAIR_BLOCKED."
            />
            <div className="mt-5">
              {group.status === "OPEN" && <p className="text-[14px] text-soft">Available once the circle is sealed.</p>}

              {group.status === "DRAWN" && !activeHandoff && (
                <div className="space-y-4">
                  {!savedAdminToken && keyField}
                  <div className="grid gap-4 lg:grid-cols-[1fr_1.15fr_auto] lg:items-end">
                    <Field label="Who dropped out?">
                      <select className="field" value={dropId} onChange={(e) => setDropId(e.target.value)}>
                        <option value="">Select a member</option>
                        {active.map((p) => (
                          <option key={p.participantId} value={p.participantId}>
                            {p.displayName}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div>
                      <span className="label">Can they still confirm?</span>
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
                    <button type="button" onClick={report} disabled={busy || !dropId} className="btn">
                      {busy ? <Spinner /> : <UserMinus className="h-4 w-4" strokeWidth={2.2} />}
                      Report dropout
                    </button>
                  </div>
                </div>
              )}

              {activeHandoff && (
                <div className="item-in">
                  <div className="max-w-[360px]">
                    <Stepper
                      steps={["Santa claims", "Member releases"]}
                      current={activeHandoff.state === "PENDING_CLAIM" ? 0 : 1}
                    />
                  </div>
                  <p className="mt-5 text-[14.5px] leading-relaxed text-soft">
                    {activeHandoff.state === "PENDING_CLAIM"
                      ? `Waiting for ${nameOf(activeHandoff.dropoutId)}'s Santa to confirm step 1 on their dashboard.`
                      : `Santa confirmed step 1. Waiting for ${nameOf(activeHandoff.dropoutId)} to release and re-seal their recipient on their dashboard.`}
                  </p>
                  <div className="mt-4">
                    <ConfirmButton
                      label="Can't complete — pause repair"
                      question="Pauses the handoff so you can run a fresh draw."
                      confirmLabel="Pause repair"
                      onConfirm={pause}
                    />
                  </div>
                </div>
              )}

              {group.status === "REPAIR_BLOCKED" && !repairNote && (
                <p className="text-[14px] leading-relaxed text-soft">
                  Repairs are paused. Use the draw tile above to seal a new circle for the remaining members.
                </p>
              )}

              {repairNote && (
                <div key={repairNote.text} className="mt-4">
                  <Banner kind={repairNote.kind}>{repairNote.text}</Banner>
                </div>
              )}
            </div>
          </div>
        </Reveal>
      </div>

      {ceremony && (
        <SealingOverlay
          names={active.map((p) => p.displayName)}
          outcome={ceremony.ok ? "ok" : "fail"}
          onDone={finishCeremony}
        />
      )}
    </div>
  );
}
