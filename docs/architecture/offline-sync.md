# Offline and sync

## Goal

Every write succeeds with no connectivity. The network only decides *when* a change reaches the
server, never *whether* it is accepted by the user.

## Local store

`apps/mobile/src/lib/offline/local-store.ts` exposes one interface with two implementations:

| Platform | Driver | Stores |
| --- | --- | --- |
| iOS / Android | `expo-sqlite` (WAL mode) | `sync_outbox`, `sync_conflicts` |
| Web | Web Storage | same data, JSON encoded |

The tables hold pending operations and unresolved conflicts. Entity caches are added with the
workspaces feature; the same driver will serve them.

## Write path

```text
1. Validate the change against the shared schema.
2. Write to the local database (optimistic, immediate).
3. Insert an operation into the outbox with a client generated operationId.
4. Update the UI. The user is already done.
5. When online, flush the outbox in batches of 50.
```

Every operation carries:

| Field | Purpose |
| --- | --- |
| `operationId` | Idempotency key. Replaying is safe. |
| `clientId` | Stable per device, so the server can attribute changes. |
| `baseVersion` | The version the client last saw; the basis for conflict detection. |
| `base` | The values the client believed were stored, for the fields it touches. With them the server can do a real three way merge; without them a stale version plus a differing value is treated as a conflict. |
| `clientTimestamp` | Ordering hint and debugging aid. Never trusted for conflict resolution. |

## Pull path

`POST /sync/pull` with an opaque cursor returns changed records since the cursor, including
tombstones (`deletedAt` set) so a delete on another device propagates. Records carry a
monotonic `version`; the client applies anything with a higher version than the local copy.

## Projection contract

The pulled record is not a raw table row: **it is the app's read model**, because screens read
from the local cache and must work with no connectivity. A projection therefore has to include
the fields the screens render, including the ones that are derived rather than stored:

| Entity | Derived fields the projection must add |
| --- | --- |
| `workspace` | `role` of the requesting user, `memberCount` |
| `list` | `itemCount` (non deleted items) |
| `bookmark`, `link` | nothing beyond `role` and `shared`, which say what the reader may do with the row and not what it is; every other field is a column. A link with no space answers `owner`/`false`, like an unassigned bookmark |
| `folder`, `list_item`, `dashboard` | nothing: the table already holds everything |

A projection that omits one of these does not fail loudly. The screen renders a blank role or a
literal `{count}` placeholder, which is why each of these fields is covered by a test in
`apps/api/test/sync.test.ts`, and the links by one in `apps/api/test/links-sync.test.ts`.

Two traps worth remembering when writing these queries with Drizzle:

- A correlated subquery that references the outer table through `${table.column}` renders an
  **unqualified** column (`"id"`) when the outer query has no join, and Postgres resolves it
  against the subquery's own table. Grouping the count in a separate query avoids the ambiguity.
- Enriching a record does not change `updatedAt`, so devices that already pulled it will not
  receive the corrected shape. A projection change needs a one-off cache reset.

## Conflict strategy (hybrid)

Decided per field, not per record:

1. **No conflict** when the client's `baseVersion` equals the current server version: apply.
2. **Three way merge** when the client sent its `base` state. Field by field:
   `server === base` means only the client wrote it, so the client value is applied; a field
   where both sides moved away from `base` is a conflict. No overlap means no conflict, and no
   user is asked to decide anything.
3. **No base state**: the server cannot tell "the other writer changed it" from "it was always
   different", so a stale version plus a differing value is treated as a conflict. Safe by
   default.
4. **Same field changed on both sides**: the server keeps its value, stores a `SyncConflict`
   with both records and returns `status: "conflict"`. The client drops the operation from the
   outbox and shows it in the sync centre.
5. **Delete versus edit**: the delete wins, the edit is preserved inside the conflict record so
   the user can restore it deliberately.
6. **Never** last-write-wins on the whole record. Silent overwrites are the failure mode this
   design exists to prevent.

Conflicts are resolved explicitly (`keep_server`, `keep_client`, `merge`), which produces a new
version and a normal audit entry.

## Retry and backoff

- Transient failures (`network`, `timeout`, `rate_limited`) increment `attempts` and retry with
  exponential backoff plus jitter, capped by `SYNC_DEFAULTS.maxAttempts` (8).
- A `rejected` result is a permanent failure for that operation: it is recorded with the reason
  and dropped from the outbox so it cannot block the queue forever.
- The engine in `apps/mobile/src/lib/offline/sync-engine.ts` owns the schedule. It flushes when
  a write is enqueued (debounced 1.5 s, so a burst becomes one batch), when the session becomes
  authenticated, when connectivity returns, and every 120 s as a safety net.
- Push and pull are serialised. A manual "sync now" joins the batch already in flight instead of
  racing it, so the same operation can never be pushed twice in parallel.
- A failed push skips the pull and grows a backoff up to 60 s, so a server that is down is not
  hammered, and nothing is reported as synced when it is not.
- Operations are sent oldest first, so the server replays them in the order the user made them.

## Sync state machine

```text
        ┌──────── offline ────────┐
        ▼                         │
idle → syncing → idle      syncing → error → (retry) → syncing
  │        │                                  │
  │        └── conflicts > 0 ──► blocked      └── backoff
  └── pending > 0 ───────────► syncing
```

The same state is exposed to the UI through `useSyncStatus()`, which reads counts from the
local store so the indicator is correct with no connectivity.

## Guarantees

| Guarantee | Mechanism |
| --- | --- |
| No lost writes | Local write happens before any network call |
| No duplicates | `operationId` idempotency |
| No silent overwrites | `baseVersion` check plus explicit conflicts |
| Deletes propagate | Tombstones in the pull stream |
| Offline is a first-class state | `offline` is a normal sync state, not an error |
| Queue cannot wedge | Permanent rejections leave the queue with a recorded reason |

## Known limits

- Background sync while the app is closed is not guaranteed on iOS. The queue is flushed on
  the next foreground; a web service worker with Background Sync is an option for the PWA.
- A very large outbox (thousands of operations) is not optimised yet. Batching plus coalescing
  per entity is the planned improvement.
- Media attachments are not part of the outbox yet: uploads resume from a separate queue
  (Phase 4).
- A board's columns are one field of one row (`lists.states`), so they merge as one value.
  Two people editing the same board at the same time do **not** get a per-column merge: the
  three way merge above compares the whole array, sees both sides moved away from `base`, and
  returns `status: "conflict"` with both arrays kept whole in the conflict record. The server
  keeps its own array, stores the conflict and stops there; nothing in it splits the array or
  picks a winner per column, so the resolution in the sync centre is one whole array or the
  other. The write that loses is not applied and is not silently discarded either: it is
  dropped from the outbox and shown for review. Editing two different columns of the same
  board at the same time is enough to get there.
- A link whose membership moves stays cached on devices that already had it. The pull filters
  by the row's current `workspaceId`, so a device that pulled it under the old space keeps its
  copy: the stream carries no record saying the link left. The server rewrites `workspaceId`
  and `ownerId` from the two ends on both write paths that can change them, but the cache on
  the other devices is corrected only when something deletes the row.
- A grant on a single node does not deliver that space's links. A grantee receives the folder
  or the list they were given and, for a whole space, everything in it; a link belongs to the
  space and not to a node, so a folder or list grant brings no link rows, and a link itself is
  not grantable in this phase. The shape is the bookmark's: sharing these entities is its own
  piece of work.
