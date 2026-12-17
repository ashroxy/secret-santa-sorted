export interface ForbiddenEdge {
  giverId: string;
  recipientId: string;
}

export interface SolveOptions {
  /** Require a single Hamiltonian cycle (default: true). Prevents 2-person sub-cycles and guarantees safe dropout splicing. */
  requireSingleCycle?: boolean;
  /** Optional random number generator returning [0, 1) for deterministic tests. Defaults to crypto.getRandomValues. */
  rng?: () => number;
}

/** Map of giverId -> recipientId. */
export type AssignmentMap = Record<string, string>;

export interface DropoutRepairResult {
  assignments: AssignmentMap;
  affectedGiverId: string;
  previousRecipientId: string;
  newRecipientId: string;
  violatedForbiddenPair: boolean;
}

export interface EncryptedEnvelopePayload {
  protocol: 'ss-sorted/v1';
  roomId: string;
  giverId: string;
  recipientId: string;
  recipientName: string;
  wishlist: string;
  edgeVersion: number;
  drawnAt: string;
}

export interface EnvelopeAadContext {
  roomId: string;
  giverId: string;
  edgeVersion: number;
  rosterHash: string;
}

export interface EncryptedEnvelope {
  alg: 'RSA-OAEP-256+A256GCM';
  encryptedKey: string;
  iv: string;
  ciphertext: string;
  aadHash: string;
  cipherHash: string;
}

export interface ParticipantKeyBundle {
  encPublicKeySpki: string;
  encPrivateKeyPkcs8: string;
  signPublicKeySpki: string;
  signPrivateKeyPkcs8: string;
}

export interface AuditEvent {
  sequence: number;
  eventType: string;
  actorId: string;
  payloadHash: string;
  prevHash: string;
  eventHash: string;
  signature: string;
  createdAt: string;
}

export interface WrappedVaultKey {
  version: 1;
  vaultId: string;
  wrapKind: 'webauthn-prf' | 'pbkdf2-passphrase';
  credentialId?: string;
  kdf: {
    name: 'HKDF-SHA-256' | 'PBKDF2-SHA-256';
    saltB64: string;
    infoB64?: string;
    iterations?: number;
  };
  aead: {
    name: 'AES-GCM';
    nonceB64: string;
    ciphertextB64: string;
    aadB64: string;
  };
  createdAt: string;
}
