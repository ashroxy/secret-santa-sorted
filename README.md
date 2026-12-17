# Secret Santa, Sorted

Server-zero-knowledge blind gift exchange built for **Winter Hacks (AWS x WeMakeDevs)**.

## Security & Architecture

- **Server-Zero-Knowledge Storage:** The AWS backend holds **zero** graph decryption keys and discards plaintext assignments immediately after encrypting each participant's edge. DynamoDB stores only opaque ciphertext, public keys, and SHA-256 audit hashes.
- **Dual-Key Web Crypto (`packages/core`):** Each browser generates separate `RSA-OAEP` (2048-bit, SHA-256) encryption and `ECDSA P-256` (SHA-256) signing keypairs via `window.crypto.subtle`.
- **AAD-Bound Hybrid Envelopes:** Matches are encrypted with a fresh `AES-256-GCM` key bound to `additionalData` (`ss-sorted/v1|roomId|giverId|edgeVersion|rosterHash`) and wrapped with the giver's `RSA-OAEP` public key.
- **Constrained Derangement Solver:** Backtracking Hamiltonian cycle solver with Warnsdorff's heuristic that respects directed and mutual forbidden pairs, failing explicitly when constraints are unsatisfiable.
- **Cooperative 2-Step Dropout Repair:** When participant `B` drops out (`A -> B -> C`), `A` claims the handoff with an ECDSA signature and `B` decrypts `C` locally, checks forbidden pairs, and re-encrypts `C` for `A`—rotating only `A`'s envelope. If `B` is offline, the room enters `REPAIR_BLOCKED` honestly rather than faking offline recovery.
- **Tamper-Evident Audit Chain:** Every state transition is appended to a SHA-256 hash chain (`prevHash -> eventHash`) verified live in the browser's **Protocol & Trust Inspector**.

## AWS Stack (`template.yaml`)

- **API Gateway (HTTP API)** + **AWS Lambda** (Node.js 20.x, ARM64)
- **Amazon DynamoDB** (`Groups`, `Participants`, `Handoffs`, `AuditLog` in `ap-south-1` Free Tier with conditional transactions and DynamoDB Streams)
- **React + Vite + Tailwind CSS** frontend (deployable on AWS Amplify)

## Local Development

```bash
npm install
npm test --workspace=@sss/core
npm run build
```

Start the local API server (`http://localhost:3001`) and frontend (`http://localhost:5173`):

```bash
npm run dev --workspace=backend
npm run dev --workspace=frontend
```

## AWS Deployment (SAM CLI)

```bash
npm run build
sam build
sam deploy --guided --region ap-south-1
```

## AI Tools Used

- Antigravity
- Gemini
