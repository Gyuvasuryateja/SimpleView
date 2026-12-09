# SimpleView Firestore Security Specification

## Data Invariants
1. A `UserProfile` document at `/users/{userId}` can only be read or created/updated by the verified Firebase user whose `request.auth.uid == userId`.
2. Listing `/users` is strictly forbidden to prevent PII leakage (`email`, `digestEmail`).
3. A `SavedDispatch` under `/users/{userId}/savedDispatches/{dispatchId}` cannot be created unless the parent `/users/{userId}` document exists and `ownerId == request.auth.uid` and `dispatchId` matches the document path ID.
4. A `CustomSynthesis` under `/users/{userId}/customSyntheses/{synthesisId}` cannot be created unless the parent `/users/{userId}` document exists and `ownerId == request.auth.uid`.
5. All timestamps (`createdAt`, `updatedAt`, `savedAt`) must equal `request.time`.
6. Unverified emails (`email_verified != true`) are rejected on all user-scoped operations.

## Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read on `/users/user_1`.
2. Verified user `user_2` attempting `get` on `/users/user_1` (cross-user PII read).
3. Verified user `user_1` attempting `list` on `/users` collection.
4. Unverified email (`email_verified: false`) attempting `create` on `/users/user_1`.
5. User `user_1` creating `/users/user_1` with `uid: "user_2"` (identity spoofing).
6. User `user_1` creating `/users/user_1` with an extra shadow field `isAdmin: true`.
7. User `user_1` updating `/users/user_1` and modifying `createdAt` or `uid` (immortal field tampering).
8. User `user_1` creating `/users/user_1` with a 500-character `displayName` (resource poisoning).
9. User `user_1` creating `/users/user_1/savedDispatches/id1` when `watchlistTopics` or `sourceUrl` uses `javascript:alert(1)` scheme.
10. User `user_1` creating `/users/user_1/savedDispatches/..bad..id` (path ID poisoning).
11. User `user_1` creating `/users/user_1/savedDispatches/d1` with `ownerId: "user_2"`.
12. User `user_2` listing `/users/user_1/savedDispatches`.
