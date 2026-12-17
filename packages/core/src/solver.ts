import type { AssignmentMap, DropoutRepairResult, ForbiddenEdge, SolveOptions } from './types.js';

export class SolverError extends Error {
  readonly code:
    | 'INSUFFICIENT_PARTICIPANTS'
    | 'DUPLICATE_PARTICIPANTS'
    | 'IMPOSSIBLE_CONSTRAINTS'
    | 'PARTICIPANT_NOT_FOUND'
    | 'INVALID_ASSIGNMENT_GRAPH';

  constructor(
    code:
      | 'INSUFFICIENT_PARTICIPANTS'
      | 'DUPLICATE_PARTICIPANTS'
      | 'IMPOSSIBLE_CONSTRAINTS'
      | 'PARTICIPANT_NOT_FOUND'
      | 'INVALID_ASSIGNMENT_GRAPH',
    message: string
  ) {
    super(message);
    this.name = 'SolverError';
    this.code = code;
  }
}

function cryptoRandom(): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] / 0x100000000;
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function buildForbiddenSet(forbiddenPairs: ForbiddenEdge[]): Set<string> {
  const set = new Set<string>();
  for (const { giverId, recipientId } of forbiddenPairs) {
    set.add(`${giverId}\0${recipientId}`);
  }
  return set;
}

/**
 * Solves a Secret Santa assignment respecting self-exclusion and forbidden pairs.
 * Defaults to a single Hamiltonian cycle so any single dropout splices cleanly.
 */
export function solveAssignments(
  participantIds: string[],
  forbiddenPairs: ForbiddenEdge[] = [],
  options: SolveOptions = {}
): AssignmentMap {
  const { requireSingleCycle = true, rng = cryptoRandom } = options;

  if (participantIds.length < 2) {
    throw new SolverError(
      'INSUFFICIENT_PARTICIPANTS',
      'At least 2 participants are required for a gift exchange.'
    );
  }

  const uniqueIds = new Set(participantIds);
  if (uniqueIds.size !== participantIds.length) {
    throw new SolverError('DUPLICATE_PARTICIPANTS', 'Participant IDs must be unique.');
  }

  const forbidden = buildForbiddenSet(forbiddenPairs);
  const n = participantIds.length;

  // Build randomized adjacency list per participant
  const candidates = new Map<string, string[]>();
  for (const giver of participantIds) {
    const allowed = participantIds.filter(
      (recipient) => recipient !== giver && !forbidden.has(`${giver}\0${recipient}`)
    );
    if (allowed.length === 0) {
      throw new SolverError(
        'IMPOSSIBLE_CONSTRAINTS',
        `Participant "${giver}" has no valid recipients under the current forbidden pairs.`
      );
    }
    candidates.set(giver, shuffleInPlace(allowed, rng));
  }

  // Check every participant has at least one possible giver
  for (const recipient of participantIds) {
    const hasGiver = participantIds.some(
      (giver) => giver !== recipient && !forbidden.has(`${giver}\0${recipient}`)
    );
    if (!hasGiver) {
      throw new SolverError(
        'IMPOSSIBLE_CONSTRAINTS',
        `Participant "${recipient}" cannot be drawn by anyone under the current forbidden pairs.`
      );
    }
  }

  if (requireSingleCycle) {
    return solveHamiltonianCycle(participantIds, candidates, forbidden, n);
  }
  return solveGeneralDerangement(participantIds, candidates);
}

function solveHamiltonianCycle(
  participantIds: string[],
  candidates: Map<string, string[]>,
  forbidden: Set<string>,
  n: number
): AssignmentMap {
  // Start from the most constrained node to prune dead branches early
  const start = [...participantIds].sort(
    (a, b) => (candidates.get(a)?.length ?? 0) - (candidates.get(b)?.length ?? 0)
  )[0];

  const visited = new Set<string>([start]);
  const path: string[] = [start];

  function backtrack(current: string): boolean {
    if (path.length === n) {
      return current !== start && !forbidden.has(`${current}\0${start}`);
    }

    const neighbors = candidates.get(current) ?? [];
    // Order unvisited neighbors by fewest remaining unvisited options (Warnsdorff's heuristic)
    const unvisitedNeighbors = neighbors
      .filter((next) => !visited.has(next))
      .sort((a, b) => {
        const degA = (candidates.get(a) ?? []).filter((x) => !visited.has(x)).length;
        const degB = (candidates.get(b) ?? []).filter((x) => !visited.has(x)).length;
        return degA - degB;
      });

    for (const next of unvisitedNeighbors) {
      visited.add(next);
      path.push(next);

      if (backtrack(next)) {
        return true;
      }

      path.pop();
      visited.delete(next);
    }

    return false;
  }

  if (!backtrack(start)) {
    throw new SolverError(
      'IMPOSSIBLE_CONSTRAINTS',
      'No valid gift exchange cycle exists with the given forbidden pairs.'
    );
  }

  const assignments: AssignmentMap = {};
  for (let i = 0; i < n; i++) {
    assignments[path[i]] = path[(i + 1) % n];
  }
  return assignments;
}

function solveGeneralDerangement(
  participantIds: string[],
  candidates: Map<string, string[]>
): AssignmentMap {
  // Order givers by fewest valid choices (MRV)
  const givers = [...participantIds].sort(
    (a, b) => (candidates.get(a)?.length ?? 0) - (candidates.get(b)?.length ?? 0)
  );
  const usedRecipients = new Set<string>();
  const assignments: AssignmentMap = {};

  function backtrack(index: number): boolean {
    if (index === givers.length) {
      return true;
    }
    const giver = givers[index];
    for (const recipient of candidates.get(giver) ?? []) {
      if (usedRecipients.has(recipient)) continue;
      usedRecipients.add(recipient);
      assignments[giver] = recipient;
      if (backtrack(index + 1)) {
        return true;
      }
      usedRecipients.delete(recipient);
      delete assignments[giver];
    }
    return false;
  }

  if (!backtrack(0)) {
    throw new SolverError(
      'IMPOSSIBLE_CONSTRAINTS',
      'No valid derangement exists with the given forbidden pairs.'
    );
  }

  return assignments;
}

/**
 * Minimal-perturbation dropout repair: splices `A -> B -> C` into `A -> C`
 * when `B` (`droppedId`) drops out, leaving all other assignments untouched.
 */
export function spliceDropout(
  assignments: AssignmentMap,
  droppedId: string,
  forbiddenPairs: ForbiddenEdge[] = []
): DropoutRepairResult {
  if (!(droppedId in assignments)) {
    throw new SolverError(
      'PARTICIPANT_NOT_FOUND',
      `Participant "${droppedId}" is not in the active assignment graph.`
    );
  }

  const remainingCount = Object.keys(assignments).length - 1;
  if (remainingCount < 2) {
    throw new SolverError(
      'INSUFFICIENT_PARTICIPANTS',
      'Cannot splice dropout: fewer than 2 active participants would remain.'
    );
  }

  const affectedGiverEntry = Object.entries(assignments).find(
    ([, recipientId]) => recipientId === droppedId
  );
  if (!affectedGiverEntry) {
    throw new SolverError(
      'INVALID_ASSIGNMENT_GRAPH',
      `No giver found pointing to "${droppedId}".`
    );
  }

  const [affectedGiverId] = affectedGiverEntry;
  const newRecipientId = assignments[droppedId];

  if (affectedGiverId === newRecipientId) {
    throw new SolverError(
      'INVALID_ASSIGNMENT_GRAPH',
      `Splicing "${droppedId}" would create a self-assignment for "${affectedGiverId}".`
    );
  }

  const forbidden = buildForbiddenSet(forbiddenPairs);
  const violatedForbiddenPair = forbidden.has(`${affectedGiverId}\0${newRecipientId}`);

  const updated: AssignmentMap = { ...assignments };
  delete updated[droppedId];
  updated[affectedGiverId] = newRecipientId;

  return {
    assignments: updated,
    affectedGiverId,
    previousRecipientId: droppedId,
    newRecipientId,
    violatedForbiddenPair,
  };
}
