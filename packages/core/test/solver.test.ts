import { describe, expect, it } from 'vitest';
import { SolverError, solveAssignments, spliceDropout } from '../src/solver.js';
import type { ForbiddenEdge } from '../src/types.js';

function assertValidCycle(assignments: Record<string, string>, expectedIds: string[]) {
  const keys = Object.keys(assignments);
  expect(keys.sort()).toEqual([...expectedIds].sort());

  const recipients = Object.values(assignments);
  expect(new Set(recipients).size).toBe(expectedIds.length);
  expect(recipients.sort()).toEqual([...expectedIds].sort());

  // Verify no self-assignments
  for (const [giver, recipient] of Object.entries(assignments)) {
    expect(giver).not.toBe(recipient);
  }

  // Verify single Hamiltonian cycle
  const visited = new Set<string>();
  let current = expectedIds[0];
  for (let i = 0; i < expectedIds.length; i++) {
    expect(visited.has(current)).toBe(false);
    visited.add(current);
    current = assignments[current];
  }
  expect(current).toBe(expectedIds[0]);
  expect(visited.size).toBe(expectedIds.length);
}

describe('solveAssignments', () => {
  it('creates a valid single-cycle derangement for 5 participants', () => {
    const ids = ['alice', 'bob', 'carol', 'dave', 'eve'];
    const result = solveAssignments(ids);
    assertValidCycle(result, ids);
  });

  it('respects directed and mutual forbidden pairs', () => {
    const ids = ['alice', 'bob', 'carol', 'dave', 'eve'];
    const forbidden: ForbiddenEdge[] = [
      { giverId: 'alice', recipientId: 'bob' },
      { giverId: 'bob', recipientId: 'alice' },
      { giverId: 'carol', recipientId: 'dave' },
    ];

    for (let i = 0; i < 25; i++) {
      const result = solveAssignments(ids, forbidden);
      assertValidCycle(result, ids);
      expect(result.alice).not.toBe('bob');
      expect(result.bob).not.toBe('alice');
      expect(result.carol).not.toBe('dave');
    }
  });

  it('throws IMPOSSIBLE_CONSTRAINTS when a participant has no valid recipients', () => {
    const ids = ['alice', 'bob', 'carol'];
    const forbidden: ForbiddenEdge[] = [
      { giverId: 'alice', recipientId: 'bob' },
      { giverId: 'alice', recipientId: 'carol' },
    ];

    expect(() => solveAssignments(ids, forbidden)).toThrowError(SolverError);
    try {
      solveAssignments(ids, forbidden);
    } catch (err) {
      expect((err as SolverError).code).toBe('IMPOSSIBLE_CONSTRAINTS');
    }
  });

  it('throws IMPOSSIBLE_CONSTRAINTS when no Hamiltonian cycle exists even though degrees > 0', () => {
    // 4 participants where {a,b} can only draw {a,b} and {c,d} can only draw {c,d}
    const ids = ['a', 'b', 'c', 'd'];
    const forbidden: ForbiddenEdge[] = [
      { giverId: 'a', recipientId: 'c' },
      { giverId: 'a', recipientId: 'd' },
      { giverId: 'b', recipientId: 'c' },
      { giverId: 'b', recipientId: 'd' },
      { giverId: 'c', recipientId: 'a' },
      { giverId: 'c', recipientId: 'b' },
      { giverId: 'd', recipientId: 'a' },
      { giverId: 'd', recipientId: 'b' },
    ];

    expect(() => solveAssignments(ids, forbidden, { requireSingleCycle: true })).toThrowError(
      SolverError
    );
    // General derangement (2 disjoint 2-cycles) still succeeds when requireSingleCycle is false
    const general = solveAssignments(ids, forbidden, { requireSingleCycle: false });
    expect(general).toEqual({ a: 'b', b: 'a', c: 'd', d: 'c' });
  });

  it('throws INSUFFICIENT_PARTICIPANTS for < 2 participants and DUPLICATE_PARTICIPANTS for duplicates', () => {
    expect(() => solveAssignments(['alice'])).toThrowError(SolverError);
    expect(() => solveAssignments(['alice', 'alice'])).toThrowError(SolverError);
  });
});

describe('spliceDropout', () => {
  it('splices A -> B -> C into A -> C without perturbing other assignments', () => {
    const initial = {
      alice: 'bob',
      bob: 'carol',
      carol: 'dave',
      dave: 'eve',
      eve: 'alice',
    };

    const repair = spliceDropout(initial, 'bob');

    expect(repair.affectedGiverId).toBe('alice');
    expect(repair.previousRecipientId).toBe('bob');
    expect(repair.newRecipientId).toBe('carol');
    expect(repair.violatedForbiddenPair).toBe(false);
    expect(repair.assignments).toEqual({
      alice: 'carol',
      carol: 'dave',
      dave: 'eve',
      eve: 'alice',
    });
    assertValidCycle(repair.assignments, ['alice', 'carol', 'dave', 'eve']);
  });

  it('flags violatedForbiddenPair when the spliced edge is forbidden', () => {
    const initial = {
      alice: 'bob',
      bob: 'carol',
      carol: 'alice',
    };
    const forbidden: ForbiddenEdge[] = [{ giverId: 'alice', recipientId: 'carol' }];

    const repair = spliceDropout(initial, 'bob', forbidden);
    expect(repair.violatedForbiddenPair).toBe(true);
    expect(repair.assignments).toEqual({
      alice: 'carol',
      carol: 'alice',
    });
  });

  it('throws INSUFFICIENT_PARTICIPANTS when splicing would leave fewer than 2 people', () => {
    const twoPerson = { alice: 'bob', bob: 'alice' };
    expect(() => spliceDropout(twoPerson, 'bob')).toThrowError(SolverError);
  });

  it('throws PARTICIPANT_NOT_FOUND for unknown participant', () => {
    const initial = { alice: 'bob', bob: 'carol', carol: 'alice' };
    expect(() => spliceDropout(initial, 'zoe')).toThrowError(SolverError);
  });
});
