# Secret Santa, Sorted

**Server-Zero-Knowledge Blind Gift Exchange** built for **Winter Hacks (Bharat Builds Tour by AWS × WeMakeDevs)**.

Most Secret Santa apps store plaintext pairings in a database where the organizer or server operator can peek. **Secret Santa, Sorted** seals every assignment inside an AAD-bound hybrid ciphertext envelope in DynamoDB so only the intended giver's browser key can open it—while still supporting constrained forbidden pairs and minimal-perturbation dropout repair.

---

## Core Engineering Differentiators

1. **Server-Zero-Knowledge Ciphertext Storage (`packages/core`):**
   - Each participant's browser generates two independent `window.crypto.subtle` keypairs: **RSA-OAEP (2048-bit, SHA-256)** for encryption and **ECDSA P-256 (SHA-256)** for event signatures.
   - Only public keys are sent to AWS. Private keys stay in the browser (with optional **PBKDF2-SHA-256 + AES-GCM** Cloud Vault backup).
   - Matches are encrypted with a fresh **AES-256-GCM** key bound to `additionalData` (`ss-sorted/v1|roomId|giverId|edgeVersion|rosterHash`) and wrapped with the giver's RSA-OAEP public key. Plaintext is discarded immediately after the draw.
2. **Constrained Single-Cycle Derangement Solver:**
   - Backtracking Hamiltonian cycle solver with Warnsdorff's heuristic enforces one-way and mutual forbidden pairs, guarantees a single global cycle (preventing isolated 2-person sub-cycles), and fails cleanly (`422`) when rules are impossible.
3. **Cooperative 2-Step Dropout Repair (`REPAIR_BLOCKED` Honesty):**
   - Because AWS holds zero decryption keys, if `B` drops out (`A → B → C`), `A` claims the handoff with an ECDSA signature and `B` decrypts `C` locally, checks forbidden pairs, and re-encrypts `C` directly for `A`'s public key—rotating **only `A`'s envelope**.
   - If `B` is offline or their key is unavailable, the system refuses to fake recovery: it transitions honestly to `REPAIR_BLOCKED` and lets the organizer trigger a fresh redraw for active members.
4. **Tamper-Evident SHA-256 Audit Chain:**
   - Every group creation, join, rule change, wishlist signature, draw, dropout, and handoff is appended to a SHA-256 hash chain (`prevHash → eventHash`) verified live in the browser's **Inspector** view (with an interactive tamper test).

---

## AWS Architecture (`ap-south-1`)

```mermaid
flowchart LR
  Browser["Browser (React + Vite + Web Crypto)"] -->|HTTPS REST| HttpApi["API Gateway HTTP API"]
  Browser <-->|WSS Live Sync| WsApi["API Gateway WebSocket API"]
  HttpApi --> Lambda["AWS Lambda (Node 20 arm64)"]
  Lambda -->|TransactWriteCommand| DDB[("Amazon DynamoDB (5 Tables)")]
  DDB -->|DynamoDB Streams| Fanout["Fanout Lambda"]
  Fanout -->|ManageConnections| WsApi
  Amplify["AWS Amplify Hosting + customHttp.yml CSP"] --> Browser
```

- **Compute:** AWS Lambda (`nodejs20.x`, `arm64`, `esbuild` ESM) with AWS X-Ray active tracing and 14-day CloudWatch Log retention.
- **API:** API Gateway HTTP API (rate-throttled + CORS) and WebSocket API (`$connect`, `$disconnect`, DynamoDB Streams fanout).
- **Database:** Amazon DynamoDB (`PAY_PER_REQUEST`, SSE enabled, TTL auto-expiry) across `Groups`, `Participants`, `Handoffs`, `AuditLog`, and `Connections` tables with conditional transactions (`ConditionExpression`) preventing race conditions.
- **Observability & Edge Security:** IaC `AWS::CloudWatch::Dashboard` (`SecretSantaDashboard`) + `customHttp.yml` enforcing strict Content-Security-Policy, HSTS, and `X-Frame-Options: DENY` on AWS Amplify.

---

## Project Structure

```text
├── packages/core/     # Shared solver, RSA-OAEP/AES-GCM envelopes, ECDSA, SHA-256 audit chain, Cloud Vault
├── backend/           # Express local server, AWS Lambda handlers, Memory & DynamoDB repositories
├── frontend/          # React + Vite + Tailwind CSS UI (Create, Join, Organizer, Dashboard, Inspector, 5-Person Demo)
├── template.yaml      # AWS SAM infrastructure (HTTP API, WebSocket API, Lambdas, DynamoDB, CloudWatch Dashboard)
├── amplify.yml        # AWS Amplify monorepo build spec
└── customHttp.yml     # Edge security headers & CSP for Amplify Hosting
```

---

## Local Development & Verification

```bash
npm ci
npm run build --workspace=@sss/core
npm test --workspace=@sss/core
npm test --workspace=@sss/backend
npm run typecheck --workspace=@sss/frontend
npm run build
```

Run the local API server (`http://localhost:3001`) and frontend (`http://localhost:5173`):

```bash
npm run build --workspace=@sss/backend
node backend/dist/server.js
npm run dev --workspace=@sss/frontend
```

### Local AWS DynamoDB Mode (No Credit Card Required)

To run against the official **AWS DynamoDB Local** engine (`http://localhost:8000`) instead of in-memory storage:

```powershell
# 1. Start DynamoDB Local on port 8000 (Java 17+)
java -D"java.library.path=C:\Users\User\.aws-local\dynamodb-local\DynamoDBLocal_lib" -jar "C:\Users\User\.aws-local\dynamodb-local\DynamoDBLocal.jar" -sharedDb -port 8000

# 2. Create tables & start backend in DynamoDB mode
$env:DYNAMODB_ENDPOINT="http://localhost:8000"
$env:GROUPS_TABLE="Groups"; $env:PARTICIPANTS_TABLE="Participants"; $env:HANDOFFS_TABLE="Handoffs"; $env:AUDIT_TABLE="AuditLog"
node backend/dist/initLocalDynamo.js
node backend/dist/server.js
```

Verify unreadable ciphertext rows directly with AWS CLI:

```powershell
aws dynamodb scan --table-name Participants --endpoint-url http://localhost:8000 --region ap-south-1
```

---

## AWS Deployment (`ap-south-1`)

```bash
npm run build
sam build
sam deploy --guided --region ap-south-1
```

In **AWS Amplify Hosting**, connect the repository (uses [amplify.yml](amplify.yml) and [customHttp.yml](customHttp.yml)) and set environment variables from the SAM stack outputs:
- `VITE_API_URL` → `ApiUrl`
- `VITE_WS_URL` → `WsUrl`

Pass the Amplify origin back into SAM `CorsOrigin` to lock down API Gateway CORS.

---

## AI Tools Used

- **Antigravity**
