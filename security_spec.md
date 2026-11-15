# Security Specification: Firestore Rules for Riffle

## Data Invariants
1. A `reported_media/{reportId}` document must have a valid deterministic document ID (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
2. Every `reported_media` document must contain `mediaId`, `mediaKeys`, `active`, and `createdAt`, with no shadow/extra fields (`hasOnly` enforced).
3. `createdAt` must equal `request.time` (server-enforced temporal integrity).
4. `active` must be `true` on creation; `reported_media` is append-only (`update` and `delete` are denied for all clients so nobody can un-suppress or tamper with reported media).
5. `mediaKeys` is strictly bounded (`1 <= size <= 16`) with string element validation on index 0.
6. No PII (`email`, `phone`, `address`, `name`) is stored in `reported_media`.
7. `list` queries on `reported_media` explicitly enforce `resource.data.active == true`.
8. Default-deny catch-all `match /{document=**} { allow read, write: if false; }` denies all other paths.

## Dirty Dozen Payloads (Expected: PERMISSION_DENIED)
1. Invalid document ID containing path traversal or oversized string (>128 chars).
2. Missing required field (`mediaId` omitted).
3. Missing required field (`mediaKeys` omitted).
4. Shadow/ghost field injection (`isAdmin: true`).
5. `active: false` on create (attempting to create an inactive suppression entry).
6. Oversized `mediaId` (>1024 chars, resource exhaustion).
7. Client-forged `createdAt` timestamp not equal to `request.time`.
8. Empty `mediaKeys` array (`[]`) or oversized `mediaKeys` (>16 items).
9. Non-string first element in `mediaKeys` (`[123]`).
10. Wrong type for `mediaUrl` (`12345` instead of string) or oversized `mediaUrl` (>1024 chars).
11. Attempting `update` on an existing `reported_media` document (e.g., setting `active: false`).
12. Attempting `delete` on an existing `reported_media` document or writing to an undeclared collection `/admins/attacker`.
