import { decryptText, encryptText, generateKey, importKey, randomId, sha256 } from "./crypto";

/* ------------------------------- types ------------------------------ */

export interface Envelope {
  blob: string;
  sealedAt: number;
  void: boolean;
}

export interface Participant {
  id: string;
  name: string;
  wishlistEnc: string;
  fingerprint: string;
  joinedAt: number;
  dropped: boolean;
  envelope: Envelope | null;
}

export interface LogEntry {
  seq: number;
  ts: number;
  actor: string;
  action: string;
  detail: string;
  prevHash: string;
  hash: string;
}

/** Two-step handoff: the dropped member releases, then their Santa confirms. */
export interface PendingRepair {
  droppedId: string;
  stage: "awaiting_dropped" | "awaiting_santa";
}

export interface Exchange {
  id: string;
  code: string;
  name: string;
  budget: string;
  organizerKeyHash: string;
  exclusions: [string, string][];
  participants: Participant[];
  status: "open" | "drawn" | "repair_blocked";
  pendingRepair: PendingRepair | null;
  blockedReason: string | null;
  log: LogEntry[];
  createdAt: number;
  drawnAt: number | null;
}

export type Vault = Record<string, string>; // participantId -> exported key
export type Identity = { kind: "organizer" } | { kind: "participant"; id: string } | null;

export interface ActionResult {
  ex: Exchange;
  ok: boolean;
  reason?: string;
}

interface Sealed {
  recipientId: string;
  recipientName: string;
  wishlist: string;
}

/* ---------------------------- persistence --------------------------- */

const LS_EX = "santa.exchange.v2";
const LS_VAULT = "santa.vault.v2";
const LS_ID = "santa.identity.v2";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode / sandboxed frame) — keep running in memory */
  }
}

export const loadExchange = () => read<Exchange | null>(LS_EX, null);
export const persistExchange = (ex: Exchange | null) => write(LS_EX, ex);
export const loadVault = () => read<Vault>(LS_VAULT, {});
export const persistVault = (v: Vault) => write(LS_VAULT, v);
export const loadIdentity = () => read<Identity>(LS_ID, null);
export const persistIdentity = (i: Identity) => write(LS_ID, i);

export function wipeAll() {
  for (const k of [LS_EX, LS_VAULT, LS_ID, "santa.exchange.v1", "santa.vault.v1", "santa.identity.v1"]) {
    write(k, null);
  }
}

/* ----------------------- tamper-evident log ------------------------- */

function chainHash(prev: string, e: Pick<LogEntry, "seq" | "ts" | "actor" | "action" | "detail">) {
  return sha256(`${prev}|${e.seq}|${e.ts}|${e.actor}|${e.action}|${e.detail}`);
}

export async function appendLog(
  ex: Exchange,
  actor: string,
  action: string,
  detail: string
): Promise<Exchange> {
  const prevHash = ex.log.length ? ex.log[ex.log.length - 1].hash : "GENESIS";
  const base = { seq: ex.log.length, ts: Date.now(), actor, action, detail };
  const hash = await chainHash(prevHash, base);
  return { ...ex, log: [...ex.log, { ...base, prevHash, hash }] };
}

/** Re-computes every hash. An entry fails if its content or its link to the previous entry changed. */
export async function verifyChain(log: LogEntry[]): Promise<boolean[]> {
  const out: boolean[] = [];
  let prev = "GENESIS";
  for (const e of log) {
    out.push(e.prevHash === prev && e.hash === (await chainHash(prev, e)));
    prev = e.hash;
  }
  return out;
}

/* ----------------------------- lifecycle ---------------------------- */

function blankExchange(name: string, budget: string, code: string, organizerKeyHash: string): Exchange {
  return {
    id: randomId(8),
    code,
    name,
    budget,
    organizerKeyHash,
    exclusions: [],
    participants: [],
    status: "open",
    pendingRepair: null,
    blockedReason: null,
    log: [],
    createdAt: Date.now(),
    drawnAt: null,
  };
}

export async function createExchange(
  name: string,
  budget: string
): Promise<{ ex: Exchange; organizerKey: string }> {
  const organizerKey = randomId(18);
  let ex = blankExchange(name, budget, randomId(6), await sha256(organizerKey));
  ex = await appendLog(ex, "organizer", "GROUP_CREATED", `Exchange "${name}" created with a ${budget} gift budget.`);
  return { ex, organizerKey };
}

export async function addParticipant(
  ex: Exchange,
  name: string,
  wishlist: string
): Promise<{ ex: Exchange; participant: Participant; jwkStr: string }> {
  const { key, jwkStr, fingerprint } = await generateKey();
  const participant: Participant = {
    id: randomId(8),
    name,
    wishlistEnc: await encryptText(key, wishlist),
    fingerprint,
    joinedAt: Date.now(),
    dropped: false,
    envelope: null,
  };
  let next: Exchange = { ...ex, participants: [...ex.participants, participant] };
  next = await appendLog(
    next,
    name,
    "JOINED",
    `${name} joined and sealed a private wishlist (key fingerprint ${fingerprint}).`
  );
  return { ex: next, participant, jwkStr };
}

export async function updateWishlist(
  ex: Exchange,
  participantId: string,
  wishlist: string,
  vault: Vault
): Promise<Exchange> {
  const p = ex.participants.find((x) => x.id === participantId);
  if (!p || !vault[participantId]) throw new Error("missing key");
  const key = await importKey(vault[participantId]);
  const wishlistEnc = await encryptText(key, wishlist);
  const next: Exchange = {
    ...ex,
    participants: ex.participants.map((x) => (x.id === participantId ? { ...x, wishlistEnc } : x)),
  };
  return appendLog(next, p.name, "WISHLIST_UPDATED", `${p.name} re-sealed their wishlist.`);
}

/* --------------------------- the draw ------------------------------- */

/**
 * Finds one Hamiltonian cycle (a single gift-giving circle) over `ids`
 * that respects `forbidden(a, b)`: no self-draws, no broken rules.
 * Returns the order [p0 -> p1 -> ... -> p0], or null if none exists.
 */
export function findCycle(ids: string[], forbidden: (a: string, b: string) => boolean): string[] | null {
  const n = ids.length;
  if (n < 2) return null;
  const order: string[] = [ids[0]];
  const used = new Set<string>([ids[0]]);
  let steps = 0;
  const CAP = 250000;

  const dfs = (): boolean => {
    if (++steps > CAP) return false;
    if (order.length === n) return !forbidden(order[n - 1], order[0]);
    const from = order[order.length - 1];
    const cands = ids.filter((to) => to !== from && !used.has(to) && !forbidden(from, to));
    for (let i = cands.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [cands[i], cands[j]] = [cands[j], cands[i]];
    }
    for (const to of cands) {
      order.push(to);
      used.add(to);
      if (dfs()) return true;
      order.pop();
      used.delete(to);
      if (steps > CAP) return false;
    }
    return false;
  };

  return dfs() ? [...order] : null;
}

export async function runDraw(ex: Exchange, vault: Vault, fresh = false): Promise<ActionResult> {
  const active = ex.participants.filter((p) => !p.dropped);
  if (active.length < 2) {
    return { ex, ok: false, reason: "The draw needs at least two active members." };
  }
  const missing = active.find((p) => !vault[p.id]);
  if (missing) {
    return {
      ex,
      ok: false,
      reason: `${missing.name}'s key isn't on this device, so their envelope can't be sealed here.`,
    };
  }
  const forbidden = (a: string, b: string) => ex.exclusions.some(([x, y]) => x === a && y === b);
  const cycle = findCycle(
    active.map((p) => p.id),
    forbidden
  );
  if (!cycle) {
    return {
      ex,
      ok: false,
      reason:
        "No valid single circle exists under the current do-not-pair rules. Remove a rule or add another member — the draw will never break a rule to force a match.",
    };
  }

  try {
    // The plaintext pairing exists only inside this function. Each match is
    // sealed with its giver's key, and nothing else is ever stored.
    const participants = ex.participants.map((p) =>
      p.dropped && p.envelope ? { ...p, envelope: { ...p.envelope, void: true } } : p
    );
    for (let i = 0; i < cycle.length; i++) {
      const giver = participants.find((p) => p.id === cycle[i])!;
      const recipient = participants.find((p) => p.id === cycle[(i + 1) % cycle.length])!;
      const wishlist = await decryptText(await importKey(vault[recipient.id]), recipient.wishlistEnc);
      const payload: Sealed = { recipientId: recipient.id, recipientName: recipient.name, wishlist };
      const blob = await encryptText(await importKey(vault[giver.id]), JSON.stringify(payload));
      participants[participants.findIndex((p) => p.id === giver.id)] = {
        ...giver,
        envelope: { blob, sealedAt: Date.now(), void: false },
      };
    }
    let next: Exchange = {
      ...ex,
      participants,
      status: "drawn",
      pendingRepair: null,
      blockedReason: null,
      drawnAt: Date.now(),
    };
    next = await appendLog(
      next,
      "organizer",
      fresh ? "FRESH_DRAW" : "DRAW_COMPLETED",
      fresh
        ? `Fresh draw sealed a new circle for ${cycle.length} active members. Earlier envelopes are void.`
        : `Blind draw sealed a single circle for ${cycle.length} members. Master list erased.`
    );
    return { ex: next, ok: true };
  } catch {
    return { ex, ok: false, reason: "An envelope could not be sealed with the keys on this device." };
  }
}

/* ------------------------------ unlock ------------------------------ */

async function openEnvelope(p: Participant | undefined, vault: Vault): Promise<Sealed | null> {
  if (!p || !p.envelope || p.envelope.void || !vault[p.id]) return null;
  try {
    const key = await importKey(vault[p.id]);
    return JSON.parse(await decryptText(key, p.envelope.blob)) as Sealed;
  } catch {
    return null;
  }
}

export async function unlockMatch(
  p: Participant,
  vault: Vault
): Promise<{ recipientName: string; wishlist: string } | null> {
  const sealed = await openEnvelope(p, vault);
  return sealed ? { recipientName: sealed.recipientName, wishlist: sealed.wishlist } : null;
}

/* ------------------------- dropout repair ---------------------------
 * Step 1  the dropped member releases their recipient (needs their key).
 * Step 2  their Santa confirms and receives one re-sealed envelope.
 * Nobody else's match changes. If the dropped member is unreachable the
 * envelope cannot be opened, so the repair is blocked honestly.
 * Receipt-book entries never name a recipient.
 * ------------------------------------------------------------------- */

export async function blockRepair(ex: Exchange, reason: string): Promise<ActionResult> {
  let next: Exchange = { ...ex, status: "repair_blocked", pendingRepair: null, blockedReason: reason };
  next = await appendLog(
    next,
    "system",
    "REPAIR_BLOCKED",
    `Repair paused: ${reason} The organizer may run a fresh draw for the remaining active members.`
  );
  return { ex: next, ok: false, reason };
}

export async function reportDropout(
  ex: Exchange,
  droppedId: string,
  reachable: boolean,
  vault: Vault
): Promise<ActionResult> {
  const p = ex.participants.find((x) => x.id === droppedId);
  if (!p || p.dropped || ex.status !== "drawn" || ex.pendingRepair) {
    return { ex, ok: false, reason: "That dropout can't be reported right now." };
  }
  let next: Exchange = {
    ...ex,
    participants: ex.participants.map((x) => (x.id === droppedId ? { ...x, dropped: true } : x)),
  };
  next = await appendLog(next, "organizer", "DROPOUT_REPORTED", `${p.name} dropped out after the draw.`);
  if (!reachable || !vault[droppedId]) {
    return blockRepair(
      next,
      `${p.name} is unreachable, so their sealed envelope can't be opened and nobody can learn who they were gifting.`
    );
  }
  next = { ...next, pendingRepair: { droppedId, stage: "awaiting_dropped" } };
  next = await appendLog(
    next,
    "system",
    "REPAIR_STARTED",
    `Two-step handoff opened. Step 1 of 2: waiting for ${p.name} to release their recipient.`
  );
  return { ex: next, ok: true };
}

export async function releaseByDropped(ex: Exchange, vault: Vault): Promise<ActionResult> {
  const pr = ex.pendingRepair;
  if (!pr || pr.stage !== "awaiting_dropped") return { ex, ok: false, reason: "No release is pending." };
  const dropped = ex.participants.find((p) => p.id === pr.droppedId);
  const sealed = await openEnvelope(dropped, vault);
  if (!dropped || !sealed) {
    return blockRepair(
      ex,
      `${dropped?.name ?? "The dropped member"}'s envelope could not be opened with the key on this device.`
    );
  }
  let next: Exchange = { ...ex, pendingRepair: { droppedId: pr.droppedId, stage: "awaiting_santa" } };
  next = await appendLog(
    next,
    dropped.name,
    "HANDOFF_RELEASED",
    `Step 1 of 2 done: ${dropped.name} released their recipient into a sealed handoff. Waiting for their Santa to confirm.`
  );
  return { ex: next, ok: true };
}

/** True when `participantId`'s own envelope names `targetId`. Uses only that participant's key. */
export async function isSantaOf(
  ex: Exchange,
  participantId: string,
  targetId: string,
  vault: Vault
): Promise<boolean> {
  const p = ex.participants.find((x) => x.id === participantId);
  if (!p || p.dropped) return false;
  const sealed = await openEnvelope(p, vault);
  return sealed?.recipientId === targetId;
}

/** Demo helper: which persona has the pending step-2 prompt (needs every key in one vault). */
export async function findPendingSanta(ex: Exchange, vault: Vault): Promise<string | null> {
  if (!ex.pendingRepair) return null;
  for (const p of ex.participants) {
    if (await isSantaOf(ex, p.id, ex.pendingRepair.droppedId, vault)) return p.id;
  }
  return null;
}

export async function takeoverBySanta(ex: Exchange, santaId: string, vault: Vault): Promise<ActionResult> {
  const pr = ex.pendingRepair;
  if (!pr || pr.stage !== "awaiting_santa") return { ex, ok: false, reason: "No handoff is waiting." };
  const dropped = ex.participants.find((p) => p.id === pr.droppedId);
  const santa = ex.participants.find((p) => p.id === santaId);
  const sealed = await openEnvelope(dropped, vault);
  if (!dropped || !santa || !sealed || !vault[santa.id]) {
    return blockRepair(ex, "The sealed handoff could not be opened with the keys on this device.");
  }
  const recipient = ex.participants.find((p) => p.id === sealed.recipientId);
  const breaksRule = ex.exclusions.some(([a, b]) => a === santa.id && b === sealed.recipientId);
  if (!recipient || recipient.dropped || recipient.id === santa.id || breaksRule) {
    return blockRepair(ex, "A one-envelope repair isn't possible here without breaking the circle's rules.");
  }
  try {
    const payload: Sealed = { recipientId: recipient.id, recipientName: recipient.name, wishlist: sealed.wishlist };
    const blob = await encryptText(await importKey(vault[santa.id]), JSON.stringify(payload));
    const participants = ex.participants.map((p) => {
      if (p.id === santa.id) return { ...p, envelope: { blob, sealedAt: Date.now(), void: false } };
      if (p.id === dropped.id && p.envelope) return { ...p, envelope: { ...p.envelope, void: true } };
      return p;
    });
    let next: Exchange = { ...ex, participants, pendingRepair: null };
    next = await appendLog(
      next,
      "system",
      "MATCH_REPAIRED",
      `Step 2 of 2 done: one envelope was re-sealed for the Santa of ${dropped.name}. ${dropped.name}'s envelope is void; every other match is untouched.`
    );
    return { ex: next, ok: true };
  } catch {
    return blockRepair(ex, "The replacement envelope could not be sealed on this device.");
  }
}

/* --------------------------- demo factory --------------------------- */

export async function buildDemo(): Promise<{ ex: Exchange; vault: Vault }> {
  let ex = blankExchange("Office Secret Santa", "₹500", "DEMO", await sha256("demo-organizer-key"));
  ex = await appendLog(ex, "organizer", "GROUP_CREATED", 'Demo exchange "Office Secret Santa" created with a ₹500 gift budget.');

  const vault: Vault = {};
  const people = [
    { name: "Alice", wishlist: "A mechanical keyboard and a bag of single-origin coffee beans. Size M, loves film photography." },
    { name: "Bob", wishlist: "Noise-cancelling earbuds, a hardcover sci-fi novel, and anything with dark chocolate." },
    { name: "Carol", wishlist: "A scented candle, a leather notebook, and tickets to a live gig. Allergic to nuts." },
    { name: "Dave", wishlist: "A chess clock, craft-beer vouchers, and a warm scarf. Size L." },
    { name: "Eve", wishlist: "Watercolour paints, a framed print of mountains, and herbal tea. No flowers, please." },
  ];
  for (const person of people) {
    const res = await addParticipant(ex, person.name, person.wishlist);
    ex = res.ex;
    vault[res.participant.id] = res.jwkStr;
  }
  const id = (n: string) => ex.participants.find((p) => p.name === n)!.id;
  ex = {
    ...ex,
    exclusions: [
      [id("Alice"), id("Bob")],
      [id("Bob"), id("Alice")],
      [id("Carol"), id("Dave")],
    ],
  };
  ex = await appendLog(ex, "organizer", "RULES_SET", "Do-not-pair rules set: Alice and Bob (mutual), Carol cannot draw Dave (one-way).");
  return { ex, vault };
}
