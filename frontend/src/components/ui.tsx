import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CircleCheck, Copy, Info, TriangleAlert, X } from "lucide-react";
import type { AuditEvent } from "@sss/core";
import type { GroupDetailsResponse } from "../api";
import type { Exchange, Identity as DemoIdentity, Vault } from "../lib/engine";
import { cn } from "../utils/cn";

/* --------------------------------- types -------------------------------- */

export type View = "home" | "create" | "join" | "organizer" | "dashboard" | "inspector" | "demo";
export type Tone = "ok" | "warn" | "info";
export interface Note {
  kind: Tone;
  text: string;
}

export type AppIdentity = { kind: "organizer" } | { kind: "participant"; id: string } | null;

export interface ActiveSession {
  groupId: string;
  inviteToken?: string;
}

export interface Ctx {
  session: ActiveSession | null;
  setSession: (s: ActiveSession | null) => void;
  group: GroupDetailsResponse | null;
  auditEvents: AuditEvent[];
  refreshGroup: (groupId?: string) => Promise<GroupDetailsResponse | null>;
  identity: AppIdentity;
  setIdentity: (i: AppIdentity) => void;
  go: (v: View) => void;
  toast: (text: string, kind?: "ok" | "warn") => void;
  vaultTick: number;
  bumpVault: () => void;
}

export interface DemoCtx {
  exchange: Exchange | null;
  setExchange: (ex: Exchange | null) => void;
  vault: Vault;
  setVault: (v: Vault) => void;
  identity: DemoIdentity;
  setIdentity: (i: DemoIdentity) => void;
  go: (v: View) => void;
  toast: (text: string, kind?: "ok" | "warn") => void;
}

export const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

/* -------------------------------- layout -------------------------------- */

export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true);
          obs.disconnect();
        }
      },
      { threshold: 0.08 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ transitionDelay: `${delay}ms` }} className={cn("reveal", inView && "in", className)}>
      {children}
    </div>
  );
}

export function SectionHead({ eyebrow, title, sub }: { eyebrow: string; title: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <p className="eyebrow">{eyebrow}</p>
      <h2 className="mt-3 font-display text-[30px] font-semibold leading-[1.12] tracking-tight text-ink [overflow-wrap:anywhere] sm:text-[40px]">
        {title}
      </h2>
      {sub && <p className="mt-3 max-w-[620px] text-[15.5px] leading-relaxed text-soft">{sub}</p>}
    </div>
  );
}

export function TileHead({ icon, title, sub, aside }: { icon: ReactNode; title: string; sub?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-start gap-3.5">
      <span className="well">{icon}</span>
      <div className="min-w-0 flex-1">
        <h3 className="text-[15px] font-bold leading-snug text-ink">{title}</h3>
        {sub && <p className="mt-1 text-[14px] leading-relaxed text-soft">{sub}</p>}
      </div>
      {aside}
    </div>
  );
}

export function EmptyState({ eyebrow, title, text, children }: { eyebrow: string; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-3xl pt-10">
      <div className="neu px-7 py-9 text-center sm:px-10">
        <div className="flex justify-center">
          <Medallion size={84} />
        </div>
        <p className="eyebrow mt-7">{eyebrow}</p>
        <h2 className="mt-3 font-display text-[28px] font-semibold leading-tight text-ink">{title}</h2>
        <p className="mx-auto mt-3 max-w-[440px] text-[15px] leading-relaxed text-soft">{text}</p>
        {children && <div className="mt-7 flex flex-wrap justify-center gap-3">{children}</div>}
      </div>
    </div>
  );
}

/* --------------------------------- forms -------------------------------- */

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-2 block text-[13.5px] leading-relaxed text-soft">{hint}</span>}
    </label>
  );
}

export function Banner({ kind = "info", children }: { kind?: Tone; children: ReactNode }) {
  const Icon = kind === "ok" ? CircleCheck : kind === "warn" ? TriangleAlert : Info;
  return (
    <div className={cn("banner", `is-${kind}`)} role={kind === "warn" ? "alert" : "status"}>
      <Icon className="mt-[2px] h-4 w-4 shrink-0" strokeWidth={2.2} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex cursor-pointer items-center gap-3 rounded-full"
    >
      <span className={cn("toggle", checked && "is-on")}>
        <span className="toggle-knob" />
      </span>
      <span className="text-[14px] font-semibold text-soft">{label}</span>
    </button>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn("segment", value === o.value && "is-active")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({
  text,
  label = "Copy",
  onCopied,
  className,
}: {
  text: string;
  label?: string;
  onCopied?: () => void;
  className?: string;
}) {
  const [ok, setOk] = useState(false);
  const copy = async () => {
    await copyText(text);
    setOk(true);
    onCopied?.();
    window.setTimeout(() => setOk(false), 1600);
  };
  return (
    <button type="button" onClick={copy} className={cn("btn btn-sm", className)}>
      {ok ? (
        <Check key="ok" className="pop h-3.5 w-3.5 text-ok" strokeWidth={3} />
      ) : (
        <Copy key="copy" className="h-3.5 w-3.5" strokeWidth={2.2} />
      )}
      {ok ? "Copied" : label}
    </button>
  );
}

/** Destructive actions ask once more, inline, before they run. */
export function ConfirmButton({
  label,
  question,
  confirmLabel,
  onConfirm,
  icon,
}: {
  label: string;
  question: string;
  confirmLabel: string;
  onConfirm: () => void;
  icon?: ReactNode;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 6000);
    return () => window.clearTimeout(t);
  }, [armed]);

  if (!armed) {
    return (
      <button type="button" className="btn btn-sm" onClick={() => setArmed(true)}>
        {icon}
        {label}
      </button>
    );
  }
  return (
    <span className="item-in inline-flex flex-wrap items-center gap-2.5">
      <span className="text-[13.5px] font-semibold text-danger">{question}</span>
      <button
        type="button"
        className="btn btn-sm btn-danger"
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="btn btn-sm" onClick={() => setArmed(false)}>
        Cancel
      </button>
    </span>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="stepper" aria-label="Progress">
      {steps.map((label, i) => (
        <li key={label} className="contents">
          <span className="flex flex-col items-center gap-2">
            <span
              className={cn("step-node", i < current && "is-done", i === current && "is-current")}
              aria-current={i === current ? "step" : undefined}
            >
              {i < current ? <Check className="pop h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span
              className={cn(
                "hidden text-[10px] font-extrabold uppercase tracking-[0.12em] sm:block",
                i === current ? "text-accent" : "text-soft"
              )}
            >
              {label}
            </span>
          </span>
          {i < steps.length - 1 && <span className={cn("step-bar", i < current && "is-done")} aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------ brand pieces ---------------------------- */

export function Medallion({
  size = 64,
  fast = false,
  stamped = false,
  className,
}: {
  size?: number;
  fast?: boolean;
  stamped?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn("medallion", stamped && "is-stamped", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <span className="medallion-well">
        <span className={cn("medallion-ring", fast && "is-fast")} />
        <span className="medallion-core" style={{ fontSize: Math.round(size * 0.27) }}>
          S
        </span>
      </span>
    </span>
  );
}

/** The single gift-giving circle: member tiles orbiting the seal. */
export function CircleDial({
  names,
  size = 320,
  state = "idle",
  className,
}: {
  names: string[];
  size?: number;
  state?: "idle" | "working" | "ok" | "fail";
  className?: string;
}) {
  const n = Math.max(names.length, 1);
  return (
    <div
      className={cn("dial", `is-${state}`, className)}
      style={{ width: size, fontSize: Math.max(12, Math.round(size * 0.05)) }}
      aria-hidden="true"
    >
      <div className="dial-well" />
      <svg className="dial-track" viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="36" />
      </svg>
      <div className="dial-orbit">
        {names.map((name, i) => {
          const a = (i / n) * Math.PI * 2 - Math.PI / 2;
          return (
            <span
              key={`${name}-${i}`}
              className="dial-node"
              style={{ left: `${50 + 36 * Math.cos(a)}%`, top: `${50 + 36 * Math.sin(a)}%` }}
            >
              <span className="dial-tile">{name.charAt(0).toUpperCase()}</span>
            </span>
          );
        })}
      </div>
      <div className="dial-center">
        <Medallion size={Math.round(size * 0.3)} fast={state === "working"} stamped={state === "ok"} />
      </div>
    </div>
  );
}

const SEAL_STEPS = [
  "Shuffling the circle",
  "Checking do-not-pair rules",
  "Sealing each envelope",
  "Erasing the master list",
];

/** Plays while a draw resolves. Fails visibly at the rules check when no valid circle exists. */
export function SealingOverlay({
  names,
  outcome,
  onDone,
}: {
  names: string[];
  outcome: "ok" | "fail";
  onDone: () => void;
}) {
  const [done, setDone] = useState(0);
  const [phase, setPhase] = useState<"working" | "ok" | "fail">("working");
  const [closing, setClosing] = useState(false);
  const cb = useRef(onDone);
  cb.current = onDone;

  useEffect(() => {
    const quick = prefersReducedMotion();
    const per = quick ? 80 : 480;
    const stopAt = outcome === "ok" ? SEAL_STEPS.length : 1;
    const timers: number[] = [];
    for (let i = 1; i <= stopAt; i++) timers.push(window.setTimeout(() => setDone(i), per * i));
    const end = per * stopAt + (outcome === "ok" ? 120 : per);
    timers.push(window.setTimeout(() => setPhase(outcome), end));
    timers.push(window.setTimeout(() => setClosing(true), end + (quick ? 250 : 1000)));
    timers.push(window.setTimeout(() => cb.current(), end + (quick ? 350 : 1340)));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [outcome]);

  const title =
    phase === "ok" ? "Sealed. The master list is gone." : phase === "fail" ? "No valid circle" : "Sealing the circle";

  return createPortal(
    <div className={cn("overlay", closing && "is-out")} role="status" aria-live="polite">
      <div className="neu overlay-card w-full max-w-[400px] px-7 py-8">
        <div className="flex justify-center">
          <CircleDial names={names} size={210} state={phase} />
        </div>
        <h3 key={phase} className="item-in mt-7 text-center font-display text-[22px] font-semibold text-ink">
          {title}
        </h3>
        <ul className="mt-5 space-y-2.5">
          {SEAL_STEPS.map((label, i) => {
            const isDone = i < done;
            const isFailed = phase === "fail" && i === done;
            const isActive = phase === "working" && i === done;
            return (
              <li
                key={label}
                className={cn(
                  "flex items-center gap-3 text-[14.5px] font-semibold transition-colors duration-300",
                  isDone ? "text-ink" : isFailed ? "text-danger" : isActive ? "text-accent" : "text-faint"
                )}
              >
                <span className="well h-7 w-7 rounded-full">
                  {isDone ? (
                    <Check className="pop h-3.5 w-3.5 text-ok" strokeWidth={3} />
                  ) : isFailed ? (
                    <X className="pop h-3.5 w-3.5 text-danger" strokeWidth={3} />
                  ) : isActive ? (
                    <Spinner />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-faint" />
                  )}
                </span>
                {label}
              </li>
            );
          })}
        </ul>
      </div>
    </div>,
    document.body
  );
}

/* --------------------------------- toasts ------------------------------- */

export interface ToastItem {
  id: number;
  text: string;
  kind: "ok" | "warn";
  leaving?: boolean;
}

export function ToastHost({ items }: { items: ToastItem[] }) {
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-5 z-[95] flex flex-col items-center gap-2.5 px-4"
      aria-live="polite"
    >
      {items.map((t) => (
        <div key={t.id} className={cn("toast", t.leaving && "is-leaving")}>
          <span className={cn("toast-dot", t.kind === "warn" && "is-warn")}>
            {t.kind === "ok" ? (
              <Check className="h-3.5 w-3.5" strokeWidth={3} />
            ) : (
              <TriangleAlert className="h-3.5 w-3.5" strokeWidth={2.4} />
            )}
          </span>
          {t.text}
        </div>
      ))}
    </div>
  );
}
