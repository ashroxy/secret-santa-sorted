# Secret Santa, Sorted

**Client-Encrypted Blind Gift Exchange** built on **AWS** for **Winter Hacks (Bharat Builds Tour by AWS × WeMakeDevs)**.

**[Watch the 2:52 Demo Video on YouTube →](https://youtu.be/7v-eIfQwqlo)**

Most Secret Santa apps store plaintext pairings in a database where the organizer or server operator can peek. **Secret Santa, Sorted** seals every match inside an AAD-bound hybrid ciphertext envelope in Amazon DynamoDB so only the intended giver's browser key can open it—while supporting constrained forbidden pairs and minimal-perturbation dropout repair.

> **Security boundary:** This app uses client-side authenticated encryption (`RSA-OAEP-256` + `AES-256-GCM`) and a SHA-256/ECDSA hash-chained audit log. It does **not** use a zk-SNARK zero-knowledge proof.

---

## Why This Architecture Stands Out

| Problem | Typical App | Secret Santa, Sorted |
|---|---|---|
| **Pairing Privacy** | Plaintext `giver → recipient` rows in DB | **RSA-OAEP-256 + AES-256-GCM** envelopes; plaintext discarded immediately after encryption |
| **Forbidden Pairs** | Ad-hoc retries or broken 2-person loops | **Single Hamiltonian cycle solver** (`crypto.getRandomValues` + Warnsdorff backtracking) |
| **Post-Draw Dropout** | Full group reshuffle or organizer peeks | **Cooperative 2-step handoff** rotates only the affected giver's envelope; honest `REPAIR_BLOCKED` if offline |
| **Auditability** | Unverified logs | **SHA-256 hash chain + ECDSA P-256 signatures**, verified live in the browser Inspector |
| **Key Recovery** | Server key escrow | **PBKDF2 (600k iterations) + WebAuthn Hardware Passkey PRF** encrypted Cloud Vault |

---

## AWS & Cryptographic Architecture (`ap-south-1`)

```mermaid
flowchart LR
  Browser["Browser (React 19 + Web Crypto API)"] -->|HTTPS REST| HttpApi["API Gateway HTTP API"]
  Browser <-->|WSS Live Sync| WsApi["API Gateway WebSocket API"]
  HttpApi --> Lambda["AWS Lambda (Node.js 22 arm64)"]
  Lambda -->|TransactWriteCommand| DDB[("Amazon DynamoDB (5 Tables)")]
  DDB -->|DynamoDB Streams| Fanout["Fanout Lambda"]
  Fanout -->|ManageConnections| WsApi
  Amplify["AWS Amplify Hosting + Strict CSP"] --> Browser
```

### Cooperative 2-Step Dropout Repair (`A → B → C` becomes `A → C`)

Because AWS holds zero decryption keys, repairing a dropout without exposing the graph requires cooperation from `A` (the Santa) and `B` (the leaving member):

```mermaid
sequenceDiagram
  participant Org as Organizer / B
  participant API as AWS Lambda + DynamoDB
  participant A as A (B's Santa)
  participant B as B (Leaving Member)

  Org->>API: Initiate dropout for B
  A->>API: Step 1 — Claim handoff (ECDSA signed)
  Note over A,API: Predecessor A is locked in DynamoDB
  B->>B: Decrypt own envelope (learns C) & check forbidden pairs
  B->>API: Step 2 — Re-encrypt C for A's public key (ECDSA signed)
  API->>API: Rotate ONLY A's envelope (version +1); mark B INACTIVE
```

If `B` is unreachable or lost their private key without a Cloud Vault backup, the room transitions to **`REPAIR_BLOCKED`** instead of silently faking recovery, and the organizer triggers a fresh redraw for active members.

---

## Cryptographic Guarantees & Trust Boundary

- **Dual Asymmetric Keys (`window.crypto.subtle`):** Each browser mints separate **RSA-OAEP (2048-bit, SHA-256)** encryption keys and **ECDSA P-256 (SHA-256)** signing keys. Public keys are validated as SPKI at join time (`400` on malformed keys).
- **IndexedDB Vault Persistence:** Private key bundles are stored in IndexedDB (`sss_vault_v1`) with transparent migration from legacy `localStorage`, and optional **PBKDF2 (600k iterations) + WebAuthn PRF** encrypted Cloud Vault backup.
- **AAD Context Binding:** Every AES-GCM envelope binds `additionalData = "ss-sorted/v1|{roomId}|{giverId}|{edgeVersion}|{rosterHash}"` so ciphertexts cannot be transplanted across rooms, participants, or versions.
- **Bearer & Concurrency Protection:** `adminToken` and `inviteToken` use 128-bit CSPRNG entropy compared via SHA-256 + `crypto.timingSafeEqual`. DynamoDB state transitions use atomic `TransactWriteCommand` with optimistic `version` checks.
- **API & Runtime Hardening:** Sliding-window rate limiting (`30 req/min` per IP + route on `POST`/`PATCH`, returning `429` + `Retry-After`), strict input validation (`400` on malformed payloads), sanitized `x-request-id` correlation headers, structured JSON error logs, and WebSocket `DefaultRouteSettings` throttling (`burst 50 / rate 25`).
- **Edge Hardening ([customHttp.yml](customHttp.yml)):** Enforces `script-src 'self'` (zero `'unsafe-inline'`), `object-src 'none'`, `frame-ancestors 'none'`, and HSTS on AWS Amplify.

---

## API Surface

| Method & Path | Auth | Purpose |
|---|---|---|
| `POST /groups` | Public | Create exchange with budget & deduplicated forbidden pairs |
| `GET /groups/:id` | Public | Fetch room state, public keys, handoffs, and roster metadata |
| `POST /groups/:id/join` | `inviteToken` | Join room with SPKI encryption & signing public keys |
| `PATCH /groups/:id/rules` | `adminToken` | Add/remove forbidden pairs while `OPEN` |
| `PATCH /groups/:id/participants/:pid/wishlist` | ECDSA sig | Update wishlist before draw |
| `POST /groups/:id/draw` / `redraw` | `adminToken` | Solve single cycle, encrypt envelopes, discard plaintext |
| `POST /groups/:id/dropout/initiate` | `adminToken` / ECDSA | Mark participant `DROPOUT_PENDING` |
| `POST /groups/:id/dropout/block` | `adminToken` | Transition unrecoverable handoff to `REPAIR_BLOCKED` |
| `POST /groups/:id/handoff/claim` | ECDSA sig | Santa claims cooperative handoff |
| `POST /groups/:id/handoff/fulfill` | ECDSA sig | Leaving member re-encrypts successor for Santa |
| `GET /groups/:id/envelope/:pid` | Public | Fetch opaque Base64 ciphertext envelope |
| `POST /groups/:id/vault` | ECDSA sig | Store PBKDF2 / WebAuthn-PRF wrapped key vault |
| `GET /groups/:id/vault/:pid` | Public | Retrieve encrypted key vault blob |
| `GET /groups/:id/audit` | Public | Retrieve full SHA-256 + ECDSA audit log |

---

## Project Structure

```text
├── packages/core/     # Shared solver, RSA-OAEP/AES-GCM envelopes, ECDSA, SHA-256 audit chain, Cloud Vault
├── backend/           # Express server, AWS Lambda handlers, rateLimit.ts, repositoryTypes/memory/dynamo repositories
├── frontend/          # React 19 + Vite 7 + Tailwind v4.1 UI (IndexedDB Vault, Inspector, dashboardDemo.tsx)
├── template.yaml      # AWS SAM IaC (HTTP/WS APIs, 3 Node 22 arm64 Lambdas, 5 DDB tables, dashboard, 4 alarms)
├── amplify.yml        # AWS Amplify monorepo build spec
└── customHttp.yml     # Strict CSP & security headers for Amplify Hosting
```

---

## Running Locally & Testing

```bash
npm ci
npm run build --workspace=@sss/core
npm test --workspace=@sss/core       # 16 tests (solver, envelopes, audit chain, vault crypto)
npm run build --workspace=@sss/backend
npm test --workspace=@sss/backend    # 18 tests (service, DynamoDB txns, rate limit, HTTP hardening, WS/fanout)
npm run typecheck --workspace=@sss/frontend
npm run build --workspace=@sss/frontend
```

### Local AWS DynamoDB Mode (No Credit Card Required)

```powershell
# 1. Start AWS DynamoDB Local on port 8000 (Java 17+)
java -D"java.library.path=<DYNAMODB_LOCAL_DIR>\DynamoDBLocal_lib" -jar "<DYNAMODB_LOCAL_DIR>\DynamoDBLocal.jar" -sharedDb -port 8000

# 2. Initialize tables & run backend against DynamoDB Local
$env:DYNAMODB_ENDPOINT="http://localhost:8000"
$env:GROUPS_TABLE="Groups"; $env:PARTICIPANTS_TABLE="Participants"; $env:HANDOFFS_TABLE="Handoffs"; $env:AUDIT_TABLE="AuditLog"
node backend/dist/initLocalDynamo.js
node backend/dist/server.js

# 3. Run frontend
npm run dev --workspace=@sss/frontend
```

Inspect unreadable ciphertext rows directly via AWS CLI:

```powershell
aws dynamodb scan --table-name Participants --endpoint-url http://localhost:8000 --region ap-south-1
```

---

## AWS Cloud Deployment (`ap-south-1`)

```bash
npm run build
sam build
sam deploy --guided --region ap-south-1
```

Connect the repository in **AWS Amplify Hosting** (uses [amplify.yml](amplify.yml) and [customHttp.yml](customHttp.yml)), set `VITE_API_URL` (`ApiUrl`) and `VITE_WS_URL` (`WsUrl`) from the SAM outputs, and pass the Amplify URL to `CorsOrigin`.

---

## AI Tools Used

- **Antigravity**
