# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-31

### Breaking Changes

- **Node floor raised to 22.22.1** — Node 20 is past end of life (April 2026).
- **Kernel pin moved to SiYuan 3.9.1** — 3.8.8 drifts and writes refuse; built
  on `siyuan-kernel-api` 0.8.0.
- **`createDocVerified` is now ID-addressed** — creates through
  `createDocByParent` with a client-minted NodeID on SiYuan 3.9.1. Added
  `create-refused`, `create-committed`, `create-unknown`, `document-mismatch`,
  `index-unconfirmed`; removed `parent-missing`, `ghost-intermediate`,
  `hpath-mismatch`, `unconfirmable`. `mint-title` is payload-free,
  `verification-failed` carries `docId`, `transport-unverified` carries
  `mintedId`, and `document-mismatch` carries `field`/`docId` (plus `actualId`
  on id mismatches). The title guard (`mintTitleProblem`,
  `MINT_TITLE_MAX_RUNES`, `MintTitleProblem`) is removed; only trimmed-empty
  titles are refused client-side. The caller's clock and timezone must match the
  kernel's, since the minted NodeID's timestamp defines `updated` and sibling
  ordering.
- **Write failures on HTTP 5xx and unusable 2xx now classify as
  `transport-unverified`** — verified write flows treat them as outcome-unknown
  before payload interpretation; batched routes attach their judged set.
- **`StatementKind` shrunk** — `parent-lookup` and `verified-root` removed from
  `STMT_HEADS` and the `./testing` union.
- **`moveDocVerified` destinations are notebook-scoped** — a defined
  `destRootId` must name a doc in `boxId`; missing, block-id, and
  foreign-notebook destinations return the new `destination-not-in-source`
  refusal before any mutation.
- **`deleteDocVerified` requires `boxId` and gates the doc row** — `docId` must
  resolve to a doc in `boxId`; missing, block-id, and foreign-notebook ids
  return the new `not-in-source` refusal before any walk or mutation. The
  whole-doc fresh-content-guard exemption is unchanged.
- **`insertVerified` gates pre-write walk provenance** — a `preWalk.rootId`
  mismatch returns `foreign-walk`, and an anchor absent from the complete
  `preWalk` returns `anchor-absent`, both before any kernel call.
- **Redundant public type aliases removed** — `DeleteSectionRefusal` and
  `ReplaceSectionRefusal` are now `BatchedRefusal`; `DeleteSectionUnverified`
  and `MoveSectionUnverified` are now `BatchedUnverified`; `VerificationCause`
  is now `KernelCause`.
- **`WriteKernelClient` narrowed** — it requires only `getVersion` (dropped
  `baseUrl`, `listNotebooks`, and `SearchClient`); `KernelProbeClient` remains
  the read-barrel probe shape.
- **Batched `kernel-refused` verdicts carry `judgedBlockIds`** — new
  `JudgedKernelRefusal` arm on `BatchedUnverified`.
- **Section verdict payload types exported** — `MoveSectionLandedVerdict`,
  `JudgedSectionBlock`, and `ReplaceDeleteLegJudged` now ride `./write`.
- **`planMoveSection` refuses an empty doc-end destination** — instead of
  throwing, returns the new `MoveSectionRefusal` arm `empty-destination`
  (carrying `blockId` and `destRootId`).

### Added

- The read barrel re-exports the layer-1 document-addressing and block-attribute
  types (`BlockAttrPatch`, `BlockAttrs`, `CreatedDocumentData`,
  `DocumentCapabilities`, `DocumentCreateReason`, `DocumentCreateCommitState`,
  `DocumentCreateFailure`, `DocumentPath`, `DocumentPathSegment`,
  `DocumentTitle`, `DocumentTitleFormat`, `NotebookConfData`) plus `Transaction`
  and `TransactionOperation`; the write barrel exports `CreateRefused`,
  `CreateCommitted`, `CreateUnknown`, `DocumentMismatch`, and
  `IndexUnconfirmed`.
- `kernel-refused` verdicts carry the kernel's structured `reason`.

### Changed

- **Post-write verification walks tolerate below-root vanishes** — a mid-walk
  vanish yields an incomplete walk reported through the existing unconfirmed
  arms, while a vanished root still propagates into
  `verification-failed`/`walk-failed`.
- **`createDocVerified` routes failures by kernel `commitState`** — `none`,
  `committed`, or `unknown`, with outcome-unknown responses deferred to the
  shared classifier before the 200 shape guard. `committed`/`unknown` stay
  authoritative with malformed auxiliary fields; malformed `none` payloads fall
  through to `kernel-refused`; index poll exhaustion reports
  `index-unconfirmed`.
- **`createDocVerified` leaves notebook readiness to callers** — a
  `commitState: "none"` rejection with reason `indexUnavailable` returns
  `create-refused`; callers retry once `indexState` is ready.
- **Auth-lock dodge cooldown floor corrected** — `authLockDodge` now floors at
  `authLockSeconds(7)` (120s), not `authLockSeconds(6)` (60s).

## [0.1.0] - 2026-10-22

### Added

- **Initial release of `siyuan-kernel-primitives`** — deterministic judgments
  over the [SiYuan](https://github.com/siyuan-note/siyuan) kernel HTTP API,
  built on `siyuan-kernel-api` 0.6.0 and written against one pinned kernel
  version (SiYuan **3.8.8**). Raw `.ts` sources, ESM, no build step; Node ≥ 20.
  Arm-level shapes, kernel facts, and recovery postures live on the modules'
  docstrings — this entry only names the surface.
- **Read entry** (`siyuan-kernel-primitives`) — report-only primitives, no write
  path reachable: the document-order block-tree walk and its presence/absence
  split (`partitionByAbsence`), the heading judgments, the section rule with its
  anchors and the post-delete member projection, the extended outline renderer,
  the body read, the notebook-scoped title guard, by-ID reads, the refs-graph
  read, the per-box search fan-out, notebook resolution, SQL string escaping,
  the container vocabulary, the content hash, the version pin + probe, and the
  auth-lock schedule with its dodge reducer. The layer-1 identity surface is
  re-exported here, so every install holds exactly one copy of
  `siyuan-kernel-api`.
- **Write entry** (`siyuan-kernel-primitives/write`) — the only path to the
  write verdicts: `createDocVerified`, `editVerified`, `insertVerified`,
  `replaceSectionVerified`, the `moveVerified` dispatch (row-type over the
  per-id and batched section routes), `deleteBlockVerified` /
  `deleteDocVerified`, and `deleteSectionVerified`. Each mutation returns a
  closed union carrying the evidence it was judged from — post-write walks where
  a landing judgment exists, the content the judgment observed, live-tree hpaths
  — never a bare id, never prose. Every write flow refuses on drift before any
  kernel call, and the destroy-shaped mutations other than the whole-doc delete
  take the session's served-baseline verdicts as a required input and judge
  content freshness internally, immediately before mutating.
- **Batched route** (`POST /api/transactions`) under the section deletes and the
  section move — one transaction, all-or-nothing at the transport (behind HTTP
  success); the post-write walk can still return a non-clean outcome
  (`members-survived`, `nothing-deleted`, `post-walk-truncated`) as evidence,
  never silence.
- **Test seam** (`siyuan-kernel-primitives/testing`) — `statementKind`, so a
  SQL-routed stub routes on statement identity instead of statement text.
  Deliberately off the read and write entries: production code has no reason to
  import it.
