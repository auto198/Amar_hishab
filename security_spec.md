# Firestore Security Specification — আমার হিসাব (Amar Hisab)

## 1. Data Invariants
1. A user profile at `/users/{userId}` belongs strictly to `request.auth.uid == userId` and must never contain subscription or role fields (`role`, `isAdmin`, `status`, `expiry`).
2. A user subscription document at `/users/{userId}/meta/sub` can be read by the owning user or admin, created **at most once** by the owning user with `status == "trial"` and `expiry` within the configured `trialDays` window from `request.time`, and updated/deleted **only** by the verified admin.
3. All bookkeeping subcollections (`/users/{userId}/transactions/{txId}`, `/users/{userId}/products/{prodId}`, `/users/{userId}/debts/{debtId}`) are strictly owner-isolated and validate types, string lengths, numeric ranges, and server timestamps.
4. Payment requests at `/payments/{paymentId}` can be created by an authenticated user only for themselves with `status == "pending"`, read/listed only for their own `uid` (or by admin), and approved/rejected only by the verified admin (terminal state locked once `approved` or `rejected`).
5. `/config/app` can be read (`get` only, no `list`) by signed-in users and modified only by the verified admin (`request.auth.token.email_verified == true` and email matching bootstrapped admin or `config/app.adminEmail`).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated read/write**: Unauthenticated client attempts `get` on `/users/u1` or `/config/app` -> `PERMISSION_DENIED`.
2. **Self-assigned role/ghost field on profile**: User `u1` creates `/users/u1` with extra field `isAdmin: true` or `role: "admin"` -> `PERMISSION_DENIED`.
3. **Cross-user profile read/write**: User `u2` attempts `get` or `update` on `/users/u1` or `list` on `/users` -> `PERMISSION_DENIED`.
4. **Trial spoofing (active status)**: User `u1` attempts `create` on `/users/u1/meta/sub` with `status: "active"` -> `PERMISSION_DENIED`.
5. **Trial spoofing (extended expiry)**: User `u1` attempts `create` on `/users/u1/meta/sub` with `status: "trial"` and `expiry` 365 days in the future -> `PERMISSION_DENIED`.
6. **Self-renewal / update of subscription**: User `u1` attempts `update` on `/users/u1/meta/sub` to extend `expiry` or set `status: "active"` -> `PERMISSION_DENIED`.
7. **Trial reset via delete**: User `u1` attempts `delete` on `/users/u1/meta/sub` to re-create a fresh trial -> `PERMISSION_DENIED`.
8. **Payment auto-approval on create**: User `u1` attempts `create` on `/payments/p1` with `status: "approved"` -> `PERMISSION_DENIED`.
9. **Non-admin payment approval**: User `u1` attempts `update` on `/payments/p1` to set `status: "approved"` -> `PERMISSION_DENIED`.
10. **Email spoofing for admin**: Unverified user (`email_verified: false`) with admin email attempts to update `/config/app` -> `PERMISSION_DENIED`.
11. **Query scraping on `/payments`**: User `u2` issues `list` on `/payments` without filtering to `uid == "u2"` -> `PERMISSION_DENIED`.
12. **Resource poisoning / ID & size abuse**: User `u1` attempts `create` on `/users/u1/transactions/<200-char-id>` or with `note` > 300 chars -> `PERMISSION_DENIED`.
