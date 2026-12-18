import type { AuditEvent, WrappedVaultKey } from '@sss/core';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) || '/api';

export interface ForbiddenPairInput {
  giverName: string;
  recipientName: string;
  mutual?: boolean;
}

export interface CreateGroupResponse {
  groupId: string;
  name: string;
  budget: string;
  inviteToken: string;
  adminToken: string;
  status: 'OPEN' | 'DRAWN' | 'REPAIR_BLOCKED';
  forbiddenNamePairs: Array<{ giverName: string; recipientName: string }>;
  auditHeadHash: string;
  createdAt: string;
}

export interface GroupParticipantSummary {
  participantId: string;
  displayName: string;
  status: 'ACTIVE' | 'DROPOUT_PENDING' | 'INACTIVE';
  encPublicKey: string;
  signPublicKey: string;
  hasEnvelope: boolean;
  envelopeVersion: number;
  joinedAt: string;
}

export interface HandoffSummary {
  groupId: string;
  dropoutId: string;
  state: 'PENDING_CLAIM' | 'CLAIMED' | 'ACCEPTED' | 'BLOCKED';
  predecessorId?: string;
  predecessorEncPublicKey?: string;
  predecessorEdgeVersion?: number;
  reason?: string;
  updatedAt: string;
}

export interface GroupDetailsResponse {
  groupId: string;
  name: string;
  budget: string;
  status: 'OPEN' | 'DRAWN' | 'REPAIR_BLOCKED';
  forbiddenNamePairs: Array<{ giverName: string; recipientName: string }>;
  rosterHash?: string;
  forbiddenHash?: string;
  auditHeadHash: string;
  auditSequence: number;
  createdAt: string;
  drawnAt?: string;
  version: number;
  participants: GroupParticipantSummary[];
  handoffs: HandoffSummary[];
}

export interface JoinGroupResponse {
  groupId: string;
  participantId: string;
  displayName: string;
  status: 'ACTIVE';
}

export interface DrawGroupResponse {
  groupId: string;
  status: 'DRAWN';
  drawnAt: string;
  rosterHash: string;
  forbiddenHash: string;
  envelopesStored: number;
}

export interface EnvelopeResponse {
  groupId: string;
  participantId: string;
  displayName: string;
  status: 'ACTIVE' | 'DROPOUT_PENDING' | 'INACTIVE';
  groupStatus: 'OPEN' | 'DRAWN' | 'REPAIR_BLOCKED';
  budget: string;
  groupName: string;
  rosterHash: string;
  envelopeVersion: number;
  encryptedEnvelope: string | null;
}

export interface AuditLogResponse {
  groupId: string;
  auditHeadHash: string;
  events: AuditEvent[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, (data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  createGroup: (body: {
    name: string;
    budget: string;
    forbiddenPairs: ForbiddenPairInput[];
  }) => request<CreateGroupResponse>('/groups', { method: 'POST', body: JSON.stringify(body) }),

  getGroup: (groupId: string) => request<GroupDetailsResponse>(`/groups/${groupId}`),

  joinGroup: (
    groupId: string,
    body: {
      inviteToken?: string;
      displayName: string;
      wishlist: string;
      encPublicKey: string;
      signPublicKey: string;
    }
  ) =>
    request<JoinGroupResponse>(`/groups/${groupId}/join`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  drawGroup: (groupId: string, adminToken: string) =>
    request<DrawGroupResponse>(`/groups/${groupId}/draw`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken },
      body: JSON.stringify({ adminToken }),
    }),

  redrawGroup: (groupId: string, adminToken: string) =>
    request<DrawGroupResponse>(`/groups/${groupId}/redraw`, {
      method: 'POST',
      headers: { 'x-admin-token': adminToken },
      body: JSON.stringify({ adminToken }),
    }),

  initiateDropout: (
    groupId: string,
    participantId: string,
    auth: { adminToken?: string; signature?: string }
  ) =>
    request<{ groupId: string; dropoutId: string; state: string }>(
      `/groups/${groupId}/dropout/initiate`,
      {
        method: 'POST',
        headers: auth.adminToken ? { 'x-admin-token': auth.adminToken } : {},
        body: JSON.stringify({ participantId, ...auth }),
      }
    ),

  blockDropout: (groupId: string, dropoutId: string, adminToken: string, reason?: string) =>
    request<{ groupId: string; dropoutId: string; state: string; status: string; reason: string }>(
      `/groups/${groupId}/dropout/block`,
      {
        method: 'POST',
        headers: { 'x-admin-token': adminToken },
        body: JSON.stringify({ dropoutId, adminToken, reason }),
      }
    ),

  claimHandoff: (
    groupId: string,
    body: {
      dropoutId: string;
      predecessorId: string;
      predecessorEdgeVersion: number;
      signature: string;
    }
  ) =>
    request<{ groupId: string; dropoutId: string; state: string; predecessorId: string }>(
      `/groups/${groupId}/handoff/claim`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  fulfillHandoff: (
    groupId: string,
    body: {
      dropoutId: string;
      newEncryptedEnvelope?: string;
      signature?: string;
      violatedForbiddenPair?: boolean;
    }
  ) =>
    request<{
      groupId: string;
      dropoutId: string;
      affectedGiverId: string;
      rotatedEnvelopesCount: number;
      updatedEnvelopeVersion: number;
      state: string;
    }>(`/groups/${groupId}/handoff/fulfill`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getEnvelope: (groupId: string, participantId: string) =>
    request<EnvelopeResponse>(`/groups/${groupId}/envelope/${participantId}`),

  getAuditLog: (groupId: string) => request<AuditLogResponse>(`/groups/${groupId}/audit`),

  saveVault: (
    groupId: string,
    body: { participantId: string; wrappedVault: WrappedVaultKey; signature: string }
  ) =>
    request<{ groupId: string; participantId: string; saved: boolean }>(
      `/groups/${groupId}/vault`,
      { method: 'POST', body: JSON.stringify(body) }
    ),

  getVault: (groupId: string, participantId: string) =>
    request<{ groupId: string; participantId: string; wrappedVault: WrappedVaultKey }>(
      `/groups/${groupId}/vault/${participantId}`
    ),

  updateRules: (
    groupId: string,
    adminToken: string,
    forbiddenPairs: ForbiddenPairInput[]
  ) =>
    request<{ groupId: string; forbiddenNamePairs: Array<{ giverName: string; recipientName: string }> }>(
      `/groups/${groupId}/rules`,
      {
        method: 'PATCH',
        headers: { 'x-admin-token': adminToken },
        body: JSON.stringify({ adminToken, forbiddenPairs }),
      }
    ),

  updateWishlist: (
    groupId: string,
    participantId: string,
    body: { wishlist: string; signature: string }
  ) =>
    request<{ groupId: string; participantId: string; updated: boolean }>(
      `/groups/${groupId}/participants/${participantId}/wishlist`,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),
};
