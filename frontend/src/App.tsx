import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import {
  ArrowRight,
  ChevronRight,
  EyeOff,
  Gift,
  KeyRound,
  Link2,
  Lock,
  Moon,
  Play,
  ScrollText,
  Shuffle,
  Sun,
  UserMinus,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import type { AuditEvent } from "@sss/core";
import { ApiError, api, type GroupDetailsResponse } from "./api";
import Intro from "./components/Intro";
import { Footer } from "./components/panels";
import { deleteGroupKeyBundlesAsync } from "./vault";

const DashboardView = lazy(() => import("./components/dashboard").then((m) => ({ default: m.DashboardView })));
const CreateView = lazy(() => import("./components/organizer").then((m) => ({ default: m.CreateView })));
const JoinView = lazy(() => import("./components/organizer").then((m) => ({ default: m.JoinView })));
const OrganizerView = lazy(() => import("./components/organizer").then((m) => ({ default: m.OrganizerView })));
const DemoView = lazy(() => import("./components/panels").then((m) => ({ default: m.DemoView })));
const InspectorView = lazy(() => import("./components/panels").then((m) => ({ default: m.InspectorView })));
import {
  Banner,
  CircleDial,
  Medallion,
  Reveal,
  SectionHead,
  ToastHost,
  prefersReducedMotion,
  type ActiveSession,
  type AppIdentity,
  type Ctx,
  type DemoCtx,
  type ToastItem,
  type View,
} from "./components/ui";
import * as E from "./lib/engine";
import { cn } from "./utils/cn";

type Theme = "dark" | "light";
const THEME_KEY = "santa.theme";
const SESSION_KEY = "sss_active_session_v1";
const IDENTITY_KEY = "sss_identity_v1";
const cryptoOK = typeof crypto !== "undefined" && !!crypto.subtle;
const noop = () => {};

function loadTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function loadSession(): ActiveSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as ActiveSession) : null;
  } catch {
    return null;
  }
}

function loadIdentity(): AppIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY);
    return raw ? (JSON.parse(raw) as AppIdentity) : null;
  } catch {
    return null;
  }
}

function parseInviteUrl(): { groupId: string; inviteToken: string } | null {
  const params = new URLSearchParams(location.search);
  const g = params.get("group")?.trim();
  const inv = params.get("invite")?.trim() ?? "";
  if (g) return { groupId: g, inviteToken: inv };
  const m = location.hash.match(/#\/join\/([^:/]+)(?::(.+))?/i);
  if (m) return { groupId: decodeURIComponent(m[1]), inviteToken: m[2] ? decodeURIComponent(m[2]) : "" };
  return null;
}

function initialView(): View {
  if (parseInviteUrl()) return "join";
  const s = loadSession();
  const id = loadIdentity();
  if (s && id?.kind === "organizer") return "organizer";
  if (s && id?.kind === "participant") return "dashboard";
  return "home";
}

/* -------------------------------- header -------------------------------- */

const NAV: { id: View; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "create", label: "Create" },
  { id: "join", label: "Join" },
  { id: "inspector", label: "Inspector" },
];

function Header({
  ctx,
  view,
  theme,
  onToggleTheme,
}: {
  ctx: Ctx;
  view: View;
  theme: Theme;
  onToggleTheme: (e: MouseEvent) => void;
}) {
  const group = ctx.group;
  const identityValue =
    ctx.identity?.kind === "organizer" ? "organizer" : ctx.identity?.kind === "participant" ? ctx.identity.id : "";

  const onIdentity = (v: string) => {
    if (v === "organizer") {
      ctx.setIdentity({ kind: "organizer" });
      ctx.go("organizer");
    } else if (v) {
      ctx.setIdentity({ kind: "participant", id: v });
      ctx.go("dashboard");
    } else {
      ctx.setIdentity(null);
      ctx.go("home");
    }
  };

  const identity = (wrap: string, labelCls: string) =>
    group ? (
      <label className={cn("items-center gap-2.5", wrap)}>
        <span className={cn("shrink-0 text-[10px] font-extrabold uppercase tracking-[0.14em] text-soft", labelCls)}>
          Acting as
        </span>
        <select
          value={identityValue}
          onChange={(e) => onIdentity(e.target.value)}
          className="field field-sm min-w-0 flex-1 sm:w-auto sm:max-w-[170px] sm:flex-none"
          aria-label="Acting as"
          title="Switch who you are acting as on this device"
        >
          <option value="">Select a person</option>
          <option value="organizer">Organizer</option>
          {group.participants.map((p) => (
            <option key={p.participantId} value={p.participantId}>
              {p.displayName}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  const nav = NAV.map((n) => (
    <button
      key={n.id}
      type="button"
      onClick={() => ctx.go(n.id)}
      className={cn("nav-pill max-lg:px-3", view === n.id && "is-active")}
      aria-current={view === n.id ? "page" : undefined}
    >
      {n.label}
    </button>
  ));

  return (
    <header
      className="sticky top-0 z-40 px-4 pb-4 pt-3 sm:px-6 lg:px-10 xl:px-14"
      style={{ background: "linear-gradient(var(--bg) 78%, transparent)" }}
    >
      <div className="neu header-in w-full rounded-[1.5rem] px-3 py-2.5 sm:px-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => ctx.go("home")}
            className="flex cursor-pointer items-center gap-3 rounded-full text-left"
            aria-label="Secret Santa — home"
          >
            <Medallion size={42} />
            <span className="leading-tight">
              <span className="block font-display text-[16px] font-semibold text-ink">Secret Santa</span>
              <span className="block text-[8.5px] font-extrabold uppercase tracking-[0.28em] text-accent">
                Exchange Protocol
              </span>
            </span>
          </button>

          <nav className="mx-auto hidden items-center gap-1 lg:flex" aria-label="Primary">
            {nav}
          </nav>

          <div className="ml-auto flex items-center gap-2.5 lg:ml-0">
            {identity("hidden lg:flex", "hidden xl:inline")}
            <button
              type="button"
              onClick={onToggleTheme}
              className="btn btn-icon"
              aria-label={theme === "dark" ? "Switch to the light theme" : "Switch to the dark theme"}
            >
              {theme === "dark" ? (
                <Sun key="sun" className="pop h-[18px] w-[18px]" strokeWidth={2.2} />
              ) : (
                <Moon key="moon" className="pop h-[18px] w-[18px]" strokeWidth={2.2} />
              )}
            </button>
            <button
              type="button"
              onClick={() => ctx.go("demo")}
              className={cn("btn btn-gold btn-sm whitespace-nowrap", view === "demo" && "is-pressed")}
              aria-current={view === "demo" ? "page" : undefined}
            >
              <Play className="h-3.5 w-3.5" strokeWidth={2.6} />
              <span className="hidden sm:inline">5-person demo</span>
              <span className="sm:hidden">Demo</span>
            </button>
          </div>
        </div>

        <div className="mt-2.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between lg:hidden">
          <nav className="flex items-center gap-1" aria-label="Primary">
            {nav}
          </nav>
          {identity("flex", "")}
        </div>
      </div>
    </header>
  );
}

/* --------------------------------- home --------------------------------- */

function Flow({ icon: Icon, label, steps, tone }: { icon: LucideIcon; label: string; steps: string[]; tone: "ok" | "danger" }) {
  return (
    <div className="neu-inset px-4 py-4">
      <p
        className={cn(
          "flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.14em]",
          tone === "ok" ? "text-ok" : "text-danger"
        )}
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={2.4} />
        {label}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {steps.map((s, i) => (
          <span key={s} className="flex items-center gap-2">
            <span className="neu-sm rounded-full px-3 py-1.5 text-[11.5px] font-bold text-ink">{s}</span>
            {i < steps.length - 1 && <ChevronRight className="h-3.5 w-3.5 text-faint" strokeWidth={2.4} aria-hidden="true" />}
          </span>
        ))}
      </div>
    </div>
  );
}

function HomeView({ ctx }: { ctx: Ctx }) {
  const group = ctx.group;

  const features = [
    {
      icon: Lock,
      t: "One envelope per match",
      d: "Every match is sealed with RSA-OAEP + AES-256-GCM under its giver's own public key, minted in their browser.",
    },
    {
      icon: EyeOff,
      t: "Master list erased",
      d: "The pairing exists only for the instant of the draw. DynamoDB stores only unreadable ciphertext envelopes.",
    },
    {
      icon: ScrollText,
      t: "Receipts for everything",
      d: "Each action joins a SHA-256 hash chain that anyone can re-verify, and that never names who drew whom.",
    },
  ];

  const steps = [
    { icon: Link2, t: "Create & set the rules", d: "Name the group, set the budget, and add do-not-pair rules — one-way or mutual." },
    { icon: KeyRound, t: "Join & mint your keys", d: "Each member generates an asymmetric keypair in their browser. Only the public key goes to AWS." },
    { icon: Shuffle, t: "The blind draw", d: "Everyone lands in a single circle. No self-draws, no broken rules — or a clear error instead." },
    { icon: Gift, t: "Break your own seal", d: "Each match sits in its own envelope, and only your private key opens yours." },
  ];

  const resume = () => {
    if (ctx.identity?.kind === "participant") {
      ctx.go("dashboard");
    } else {
      ctx.setIdentity({ kind: "organizer" });
      ctx.go("organizer");
    }
  };

  return (
    <div className="space-y-16 sm:space-y-20">
      {/* hero */}
      <section className="grid grid-cols-1 items-center gap-12 pt-6 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:gap-10 lg:pt-12">
        <div className="min-w-0">
          <Reveal>
            <span className="chip is-accent">The Exchange Protocol</span>
            <h1 className="mt-6 font-display text-[42px] font-semibold leading-[1.05] tracking-tight text-ink sm:text-[58px] lg:text-[64px]">
              One circle.
              <br />
              <span className="gold-text">Every gift, a secret.</span>
            </h1>
            <p className="mt-6 max-w-[540px] text-[17px] leading-relaxed text-soft sm:text-[16px]">
              A blind Secret Santa with sealed digital envelopes, do-not-pair rules and a tamper-evident receipt book.
              The draw stays fair, and your match opens only with your key.
            </p>
          </Reveal>
          <Reveal delay={120}>
            <div className="mt-9 flex flex-wrap gap-3">
              <button type="button" onClick={() => ctx.go("create")} className="btn btn-gold px-5">
                Create an exchange
                <ArrowRight className="h-4 w-4" strokeWidth={2.5} />
              </button>
              <button type="button" onClick={() => ctx.go("join")} className="btn px-5">
                <Link2 className="h-4 w-4" strokeWidth={2.2} />
                Join with invite
              </button>
              <button type="button" onClick={() => ctx.go("demo")} className="btn px-5">
                <Play className="h-4 w-4" strokeWidth={2.4} />
                Try the demo
              </button>
            </div>
          </Reveal>
        </div>
        <Reveal delay={200} className="flex min-w-0 justify-center lg:justify-end">
          <CircleDial names={["A", "B", "C", "D", "E"]} size={400} />
        </Reveal>
      </section>

      {/* resume */}
      {group && (
        <Reveal>
          <div className="neu flex flex-col items-start justify-between gap-5 px-6 py-6 sm:flex-row sm:items-center sm:px-7">
            <div className="flex items-center gap-4">
              <span className="well">
                <Gift className="h-5 w-5" strokeWidth={2} />
              </span>
              <div>
                <p className="eyebrow">Active exchange</p>
                <p className="mt-1.5 font-display text-[22px] font-semibold leading-tight text-ink">{group.name}</p>
                <p className="mt-1 text-[14px] text-soft">
                  Budget {group.budget} · {group.participants.length} members · {ctx.auditEvents.length} receipts
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="button" onClick={resume} className="btn btn-gold btn-sm">
                Resume
                <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.6} />
              </button>
              <button type="button" onClick={() => ctx.go("inspector")} className="btn btn-sm">
                Receipt book
              </button>
            </div>
          </div>
        </Reveal>
      )}

      {/* guarantees */}
      <section className="grid gap-6 md:grid-cols-3">
        {features.map((f, i) => (
          <Reveal key={f.t} delay={i * 90} className="h-full">
            <div className="neu neu-lift h-full px-6 py-6">
              <span className="well">
                <f.icon className="h-5 w-5" strokeWidth={2} />
              </span>
              <h3 className="mt-5 text-[17px] font-bold text-ink">{f.t}</h3>
              <p className="mt-2 text-[14px] leading-relaxed text-soft">{f.d}</p>
            </div>
          </Reveal>
        ))}
      </section>

      {/* how it works */}
      <section>
        <Reveal>
          <SectionHead eyebrow="How it works" title="Four moves, one fair circle" />
        </Reveal>
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map((s, i) => (
            <Reveal key={s.t} delay={i * 90} className="h-full">
              <div className="neu neu-lift relative h-full px-6 py-6">
                <span
                  className="emboss pointer-events-none absolute right-5 top-3 font-display text-[64px] font-semibold leading-none"
                  aria-hidden="true"
                >
                  {i + 1}
                </span>
                <span className="well">
                  <s.icon className="h-5 w-5" strokeWidth={2} />
                </span>
                <h3 className="mt-5 text-[17px] font-bold text-ink">{s.t}</h3>
                <p className="mt-2 text-[14px] leading-relaxed text-soft">{s.d}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* dropout */}
      <Reveal>
        <section className="neu px-6 py-7 sm:px-8">
          <div className="grid gap-8 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
            <div>
              <p className="eyebrow">When someone drops out</p>
              <h2 className="mt-3 font-display text-[26px] font-semibold leading-tight text-ink sm:text-[30px]">
                One envelope changes. The circle stays.
              </h2>
              <p className="mt-3 text-[15px] leading-relaxed text-soft">
                The Santa claims the handoff and the leaving member releases their recipient directly into a new ciphertext
                for their Santa. If the member is unreachable, their envelope can't be opened, so the app says so and
                offers a fresh draw instead of guessing.
              </p>
            </div>
            <div className="space-y-4">
              <Flow icon={UserMinus} label="Reachable" tone="ok" steps={["Santa claims", "Member releases", "One envelope re-sealed"]} />
              <Flow icon={WifiOff} label="Unreachable" tone="danger" steps={["Envelope stays shut", "REPAIR_BLOCKED", "Fresh draw for the rest"]} />
            </div>
          </div>
        </section>
      </Reveal>

      {/* demo call */}
      <Reveal>
        <section className="neu flex flex-col items-center px-6 py-10 text-center">
          <Medallion size={88} />
          <h2 className="mt-7 font-display text-[28px] font-semibold leading-tight text-ink sm:text-[32px]">
            See the whole protocol in one window
          </h2>
          <p className="mt-3 max-w-[460px] text-[15px] leading-relaxed text-soft">
            Five members, one draw, five envelopes, a dropout and the receipts to prove it. It doesn't touch any real
            exchange stored in the backend.
          </p>
          <button type="button" onClick={() => ctx.go("demo")} className="btn btn-gold mt-7">
            <Play className="h-4 w-4" strokeWidth={2.5} />
            Open the 5-person demo
          </button>
        </section>
      </Reveal>
    </div>
  );
}

/* ---------------------------------- app --------------------------------- */

export default function App() {
  const [intro, setIntro] = useState<"playing" | "revealing" | "done">("playing");
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [session, setSession] = useState<ActiveSession | null>(loadSession);
  const [group, setGroup] = useState<GroupDetailsResponse | null>(null);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [identity, setIdentity] = useState<AppIdentity>(loadIdentity);
  const [vaultTick, setVaultTick] = useState(0);
  // the demo keeps its own exchange and keys, in memory only
  const [demoEx, setDemoEx] = useState<E.Exchange | null>(null);
  const [demoVault, setDemoVault] = useState<E.Vault>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [view, setView] = useState<View>(initialView);
  const [target, setTarget] = useState<View | null>(null);

  const navTimer = useRef(0);
  const toastId = useRef(0);
  const viewRef = useRef(view);
  viewRef.current = view;

  const urlInvite = useMemo(() => parseInviteUrl(), []);

  useEffect(() => {
    try {
      if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else localStorage.removeItem(SESSION_KEY);
    } catch {
      /* storage unavailable */
    }
  }, [session]);

  useEffect(() => {
    try {
      if (identity) localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
      else localStorage.removeItem(IDENTITY_KEY);
    } catch {
      /* storage unavailable */
    }
  }, [identity]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* storage unavailable */
    }
  }, [theme]);

  const refreshGroup = useCallback(
    async (explicitGroupId?: string): Promise<GroupDetailsResponse | null> => {
      const gid = explicitGroupId ?? session?.groupId;
      if (!gid) return null;
      try {
        const [g, a] = await Promise.all([api.getGroup(gid), api.getAuditLog(gid)]);
        setGroup(g);
        setAuditEvents(a.events);
        return g;
      } catch (err) {
        if (err instanceof ApiError && err.status === 404 && !explicitGroupId) {
          setSession(null);
          setGroup(null);
          setAuditEvents([]);
          setIdentity(null);
        }
        return null;
      }
    },
    [session?.groupId]
  );

  useEffect(() => {
    const gid = urlInvite?.groupId ?? session?.groupId;
    if (gid) void refreshGroup(gid);
  }, [session?.groupId, urlInvite?.groupId, refreshGroup]);

  useEffect(() => {
    const gid = session?.groupId;
    if (!gid) return;
    if (view !== "organizer" && view !== "dashboard" && view !== "inspector") return;

    const envWs = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
    const wsBase =
      envWs || `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`;
    let ws: WebSocket | null = null;
    try {
      const sep = wsBase.includes("?") ? "&" : "?";
      ws = new WebSocket(`${wsBase}${sep}groupId=${encodeURIComponent(gid)}`);
      ws.onmessage = () => {
        void refreshGroup(gid);
      };
    } catch {
      ws = null;
    }

    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshGroup(gid);
      }
    }, 5000);

    return () => {
      window.clearInterval(id);
      if (ws && ws.readyState < WebSocket.CLOSING) {
        ws.close();
      }
    };
  }, [session?.groupId, view, refreshGroup]);

  useEffect(() => {
    if (urlInvite) history.replaceState(null, "", location.pathname);
  }, [urlInvite]);

  const toast = useCallback((text: string, kind: "ok" | "warn" = "ok") => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    window.setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, leaving: true } : x))), 2600);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2920);
  }, []);

  const go = useCallback((v: View) => {
    window.clearTimeout(navTimer.current);
    if (v === viewRef.current) {
      setTarget(null);
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      return;
    }
    setTarget(v);
    navTimer.current = window.setTimeout(
      () => {
        setView(v);
        setTarget(null);
        window.scrollTo({ top: 0, behavior: "auto" });
      },
      prefersReducedMotion() ? 0 : 180
    );
  }, []);

  const wipe = useCallback(() => {
    if (session?.groupId) {
      localStorage.removeItem(`sss_admin_${session.groupId}`);
      void deleteGroupKeyBundlesAsync(session.groupId);
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith(`sss_wishlist_${session.groupId}_`)) {
          localStorage.removeItem(k);
        }
      }
    }
    setSession(null);
    setGroup(null);
    setAuditEvents([]);
    setIdentity(null);
    toast("Session cleared from this browser", "warn");
    go("home");
  }, [go, session?.groupId, toast]);

  const toggleTheme = (e: MouseEvent) => {
    const next: Theme = theme === "dark" ? "light" : "dark";
    const apply = () => {
      flushSync(() => setTheme(next));
      document.documentElement.dataset.theme = next;
    };
    const start = (document as unknown as { startViewTransition?: (cb: () => void) => { ready: Promise<void> } })
      .startViewTransition;
    if (!start || prefersReducedMotion()) {
      apply();
      return;
    }
    const x = e.clientX || window.innerWidth - 80;
    const y = e.clientY || 40;
    const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    start
      .call(document, apply)
      .ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
          { duration: 700, easing: "cubic-bezier(0.4, 0, 0.2, 1)", pseudoElement: "::view-transition-new(root)" }
        );
      })
      .catch(noop);
  };

  const ctx: Ctx = {
    session,
    setSession,
    group,
    auditEvents,
    refreshGroup,
    identity,
    setIdentity,
    go,
    toast,
    vaultTick,
    bumpVault: () => setVaultTick((t) => t + 1),
  };

  const demoCtx: DemoCtx = {
    exchange: demoEx,
    setExchange: setDemoEx,
    vault: demoVault,
    setVault: setDemoVault,
    identity: null,
    setIdentity: noop,
    go,
    toast,
  };

  const who = identity?.kind === "participant" ? identity.id : (identity?.kind ?? "none");
  const viewKey = view === "dashboard" || view === "organizer" ? `${view}:${who}` : view;
  const showDemoReceipts = !group && !!demoEx;

  return (
    <div className="relative min-h-screen bg-base text-ink">
      {intro !== "done" && <Intro onReveal={() => setIntro("revealing")} onDone={() => setIntro("done")} />}

      {intro !== "playing" && (
        <>
          <Header ctx={ctx} view={target ?? view} theme={theme} onToggleTheme={toggleTheme} />
          <main className="w-full px-4 pb-20 sm:px-6 lg:px-10 xl:px-14">
            {!cryptoOK && (
              <div className="pt-2">
                <Banner kind="warn">
                  This page needs a secure context (HTTPS or localhost) for in-browser encryption. Keys and envelopes
                  can't be created here.
                </Banner>
              </div>
            )}
            <div key={viewKey} className={cn("view", target && "is-out")}>
              <Suspense
                fallback={
                  <div className="flex flex-col items-center py-20 text-center">
                    <Medallion size={72} fast />
                    <p className="eyebrow mt-5">Loading view</p>
                  </div>
                }
              >
                {view === "home" && <HomeView ctx={ctx} />}
                {view === "create" && <CreateView ctx={ctx} onWipe={wipe} />}
                {view === "join" && (
                  <JoinView
                    ctx={ctx}
                    initialGroupId={urlInvite?.groupId ?? ""}
                    initialInvite={urlInvite?.inviteToken ?? ""}
                  />
                )}
                {view === "organizer" && <OrganizerView ctx={ctx} />}
                {view === "dashboard" && <DashboardView ctx={ctx} />}
                {view === "inspector" && (
                  <InspectorView
                    ctx={showDemoReceipts ? undefined : ctx}
                    demoCtx={showDemoReceipts ? demoCtx : undefined}
                    note={
                      showDemoReceipts
                        ? "Showing the demo exchange. Create a real exchange and its receipts appear here instead."
                        : undefined
                    }
                  />
                )}
                {view === "demo" && <DemoView ctx={demoCtx} />}
              </Suspense>
            </div>
          </main>
          <Footer hasData={!!group} onWipe={wipe} onInspect={() => go("inspector")} />
        </>
      )}

      <ToastHost items={toasts} />
    </div>
  );
}
