# AGENTS.md

Deterministic primitives over SiYuan's kernel HTTP API. Single flat npm package;
**no build step** — raw `.ts` is published and the entry points point straight
at `.ts` files. Typechecking is `tsc --noEmit` only. Do not add an emit/build
pipeline. Node ≥ 22.22.1; the one runtime dep is `siyuan-kernel-api`, pinned
exact (`0.8.0`).

## Commands

```sh
npm ci
npm run typecheck   # tsc --noEmit
npm run lint        # oxlint --deny-warnings
npm run fmt         # oxfmt (fmt:check to verify)
npm run lint:md && npm run lint:json
npm run fmt:md && npm run fmt:json
npm test            # vitest; live suites skip unless SIYUAN_INTEGRATION=1
node scripts/check-pack.mjs   # tarball == tracked production sources
```

- CI order: `lint` → `fmt:check` → `lint:md` → `lint:json`, then `typecheck` →
  `test:ci` (`test` + `check-pack`).
- Pre-commit runs lint-staged: `oxfmt` then `oxlint --fix --deny-warnings`;
  markdown goes through `prettier` then `markdownlint-cli2`.
- Tooling configs and pinned tool versions come from `node-repo-tooling`; edit
  them there, not here. Fresh clone:
  `npx github:coreyryanhanson/node-repo-tooling#v0.1.1 sync .`; after `npm ci`:
  `npx node-repo-tooling sync .`; audit drift with
  `npx node-repo-tooling sync --check .`. JS/TS is **oxlint/oxfmt** (tabs, print
  width 80); markdown/JSON/YAML/JSONC is **prettier**, with markdown linted by
  `markdownlint-cli2`.
- `tsconfig` is strict plus `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`; optional props are typed `?: T | undefined` and
  spread conditionally. `.js` import specifiers resolve to the `.ts` files
  (nodenext) — that is why sources import `"./walk.js"`.
- When `package.json` carries a `file:` link to `siyuan-kernel-api` (the
  co-development link), the LSP's snapshot of that sibling's modules goes stale;
  `tsc --noEmit` re-reads disk and is the authority — mark a contradicting LSP
  finding false-positive instead of re-deriving it.
- `check-pack.mjs` derives the expected tarball from `git ls-files '*.ts'`
  (minus `*.test.ts`, nested test helpers, `vitest.config.ts`), so adding a root
  module means adding it to `package.json` `files` or CI fails.

## Public API = the exports map

Deep imports deliberately fail; `index.test.ts` asserts it. Anything absent from
`package.json` `exports` is unreachable. `index.test.ts` derives every
root-module export (value and type) from source and requires it to ride a barrel
or sit on its two-sided internal allow-list (stale entries and barrel/internal
overlap fail). The public/internal line over that list: SQL **text** is public
because no verdict carries it (a consumer's own independent probe must not
re-derive it); a **judgment** is internal because the verdict already rendered
it and carries its evidence.

- `siyuan-kernel-primitives` (`index.ts`) — **read barrel, report-only**: the
  walk and presence/absence split (`walkBlockTree`, `partitionByAbsence`), body
  read (`docBody`, `readDoc`), heading judgments and target, container
  vocabulary, by-ID/title-guard/refs reads, content hash, extended outline,
  search fan-out, notebook resolution, SQL escaping (`sqlString`), placement
  projections, post-delete receipt projection (`orphanedMembersOf`), version pin
  and probe, auth-lock schedule/dodge, and the re-exported layer-1 identity
  surface. Exports **no write primitive** (the re-exported layer-1 client is
  write-capable by design — that is the identity surface).
- `siyuan-kernel-primitives/write` (`write.ts`) — **the only path to the write
  verdicts and their kernels of mutation**: `createDocVerified` (ID-addressed
  guarded-create core; trimmed-empty refusal is its only title policy and
  non-empty titles submit verbatim), `editVerified`, `insertVerified`,
  `replaceSectionVerified`, `moveDocVerified`, the two-route `moveVerified`
  dispatch (heading `blockId` → batched section route, memberless or not),
  `deleteBlockVerified` / `deleteDocVerified`, and `deleteSectionVerified`
  (heading plus every member, one kernel transaction, judged from the single
  post-write walk), plus the outcome/failure vocabularies (`CreateDocOutcome`
  and its failure arms, `MutationFailure` (whose `verification-failed` cause is
  the read barrel's `KernelCause`), `KernelRefusal` / `JudgedKernelRefusal` /
  `JudgedTransportFailure` / `JudgedWalkFailure`, `BatchedRefusal` /
  `BatchedUnverified`, `ScopingRefusal` / `ForeignRefusal`, and the fresh-guard
  surface types). Importing it is the deliberate, greppable act.
- `siyuan-kernel-primitives/testing` (`testing.ts`) — the SQL routing classifier
  (`statementKind`, `stmtKind.ts`), deliberately off the read/write barrels; a
  SQL-routed stub routes on `statementKind`, never statement text.

Invariants over the surface:

- **Verdicts carry their evidence.** A write primitive returns every post-write
  fact its consumer depends on (walks, ids, hpaths) as verdict detail, so
  consumers never re-fetch state the verdict already observed — new write
  primitives follow this rule rather than returning bare ids.
- **Truncation is evidence, never silence.** `walkBlockTree` returns a
  `WalkedTree` (`{ blocks, rootId, truncated, incomplete }`): past
  `MAX_WALK_DEPTH` the walk stops and NAMES it. A truncated walk's presences are
  sound (every seen block's sibling run and parent chain are complete); its
  absences are not. `incomplete` covers the depth bound and a tolerated vanish
  (the kernel's code:-1 envelope on a walk). Post-write verification walks use
  `tolerateVanished: "belowRoot"`: a mid-walk vanish becomes an incomplete walk
  the verdicts word as unconfirmed, while a vanished root still propagates into
  the `verification-failed`/`walk-failed` arm, never a tolerated empty tree
  behind HTTP success. Positive arms (`landed`, "still present") survive
  truncation; negative arms (`absent-from-tree`, gone, `vanished`) become
  explicit unconfirmed arms (`landing-unconfirmed`, `absence-unconfirmed`,
  `post-walk-truncated`). The payload-free `walk-truncated` discriminant means
  exclusively the pre-mutation refusal (nothing applied); write-feeding
  projections take the whole `WalkedTree` and refuse it before any kernel call.
  The bare-list helpers (`inSubtree`, `landingId`, `idSet`, `byIdMap`,
  `siblingRunOf`) are the deliberate exception — each caller derives from a
  whole `WalkedTree` after a truncation gate, over an anchor's sibling run, or
  for presence/identity over a possibly incomplete walk (sound because every
  seen row's sibling run is complete). `partitionByAbsence` (read barrel) is the
  one home of the split; its tagged union (`complete` / `unconfirmed`, exported
  `PartitionByAbsence`) makes reading `absentIds` off an incomplete walk's split
  a compile error. `orphanedMembersOf` composes it over the post-delete walk,
  and downstream write flows (gnubrain) partition their acked set through it.
  The in-repo write verdicts deliberately do NOT route through it — each
  re-encodes the split under a phase-explicit name (`absence-unconfirmed`,
  `landing-unconfirmed`, `walk-truncated`), a documented decision.
- Consumers must import the `siyuan-kernel-api` identity surface (client, error
  classes, types) **from this package's read barrel**, never the dependency
  directly — this package is the sole requirer of layer 1, and that is what
  keeps `instanceof` error checks on a single copy. This repo's own tests import
  `siyuan-kernel-api` directly, which is fine: the rule binds consumers, not the
  requirer.
- The assembled statement builders (`guardExactStmt`, `guardNearStmt`,
  `ownershipStmt`) are deliberate public surface — the text a consumer's own
  independent probe or live suite runs against the kernel, so it never
  re-derives the SQL.
- Tests resolve `siyuan-kernel-primitives` by package self-reference through the
  exports map — there is no `node_modules/siyuan-kernel-primitives` symlink.

## Kernel-version coupling

- `PINNED_SIYUAN_VERSION` in `version.ts` is **3.9.1**; the primitives encode
  that kernel's behaviors and are falsified by this repo's suites.
- Public write entries take a required `KernelProbeResult` and refuse on `drift`
  _before_ any kernel call; `probeKernel` **rethrows** kernel errors (each
  caller owns its failure policy). Destroy-shaped mutations other than the
  whole-doc delete also take served-baseline verdicts for the fresh-content
  guard; both preconditions are compile-required, and a stale baseline refuses
  deterministically. Internal cores carry no probe or drift arm — each sequence
  gates drift at its first-mutation position, and the section-move gate sits
  once at `moveVerified`'s dispatch entry. Guard mechanics live on `fresh.ts`
  and `edit.ts`; create's flow details on `create.ts`.
- **Single-writer deployment posture.** All verified write sequences assume one
  writer per workspace (one kernel per workspace, one writer); they are not
  cross-writer locks. The batched section routes rely on it for single-doc
  hygiene, and `replaceSectionVerified` runs its fresh-content guard before the
  insert leg rather than re-running it before the delete leg.
- Batched transport/judgment facts live on `batch.ts`, `sectionDeleteCore.ts`,
  and `moveSectionPlan.ts`; the HTTP-5xx-and-unusable-2xx-is-unknown rule lives
  on `failure.ts`. `createDocVerified`'s ID-addressed facts live on `create.ts`:
  route, title/parent refusals, and raw endpoint payloads are live-pinned in
  `create.live.test.ts` (the fresh-notebook readiness outcome is race-dependent
  there; its structured refusal classifier is unit-pinned in `create.test.ts`),
  while the defensive classifier/shape-guard arms (malformed aux,
  outcome-unknown-before-guard, malformed-200 matrix, poll
  exhaustion/verification failure) are unit-pinned in `create.test.ts` — keep
  that split. Batched facts are live-pinned by `siyuan-kernel-api`'s
  `transactions.probe.si.test.ts` and transitively by `delete.live.test.ts`,
  `replace.live.test.ts`, `move.live.test.ts`, and `moveSection.live.test.ts`;
  arm shapes are pinned beside their modules (`sectionDeleteCore.test.ts`,
  `deleteSection.test.ts`, `replace.test.ts`, `moveSection.test.ts`).
- Re-pinning is a checklist, not a version bump: stage the
  `PINNED_SIYUAN_VERSION` bump so the exact-match live harness accepts the new
  kernel, run the live suite against it (see README), and let a green live run
  gate merging and releasing the bump.
- Index reads that must survive the blocks index's async convergence poll the
  shared window in `convergence.ts`: `VERIFY_RETRY_DELAYS_MS` is the fixed table
  and `verifyWithinWindow` the poll loop. Extend the table if a live run races
  it; do not add sleep/backoff knobs. Tests collapse the window through
  `withVerifyWindow` (importing `convergence.ts` directly, off the barrels),
  never by mutating the frozen table. Its consumers are create, doc-move, and
  doc-delete.
- The verified edit judges walk-vs-walk, never against the blocks index; its
  watched fields, absence arms, route-scoped coverage limits, and edit-only
  `absent-target` guard live on `edit.ts` and are live-pinned in
  `writePins.live.test.ts`.
- The body read rides the walk's per-child `markdown` rendering, not the export
  endpoint; its omitted-empty policy lives on `body.ts`, while the absorbed
  empty-leaf divergence and config-aware default-posture assert are live-pinned
  in `__tests__/live/body.live.test.ts` + `body.test.ts` and re-checked on every
  kernel upgrade alongside the pin checklist.

## Testing

- Unit: `__tests__/*.test.ts` plus root `index.test.ts`. Live:
  `__tests__/live/**` (never in CI). Shared unit helpers (`readStub.ts`,
  `writeStub.ts`, `sectionStub.ts`, `moveSectionStub.ts`, `nodeId.ts`,
  `surfaceScanner.ts`) live beside the tests and are imported relatively.
- `npm test` runs both vitest projects (unit default-parallel; integration
  `fileParallelism: false`); live cases are env-gated and skip by default.
  Focused runs: `npx vitest run __tests__/walk.test.ts`, add `-t "name"`, or
  filter projects with `--project unit|integration`. The reporter is `verbose`
  by default (runs tee to logs, so per-case lines stay greppable).
- Live runs need a real kernel and **mutate it**:
  `SIYUAN_INTEGRATION=1 SIYUAN_BASE_URL=… SIYUAN_API_TOKEN=… npx vitest run`.
  `SIYUAN_BASE_URL` is required (no baked default); setup asserts the kernel
  version **exactly equals** the pin and teardown asserts zero stray notebooks.
  Every live file also skips when the token is empty.
- Live files run serially in a fixed order (`INTEGRATION_ORDER` in
  `vitest.config.ts`), guarded by `__tests__/liveOrder.test.ts` against missing
  or stale entries. **The throttle file must stay last** — it arms the API-token
  auth lock for this IP (~8 min), and an unlisted file sorts after it and would
  ride the armed lock. Add any new live file to that list.
- `SIYUAN_INTEGRATION_THROTTLE=1` additionally enables the throttle case; don't
  run it twice in quick succession (it 429-locks the API-token bucket for this
  IP).

## Architecture

The module map. Every module's docstring is the canonical statement of its arm
shapes and kernel-coupled facts (the live suite rehearses them in place on
upgrade passes) — read the module for depth. Stated here: one entry per module,
plus the cross-module invariants no single module owns.

- `client.ts` — kernel capability subsets: `KernelReadClient` composes the read
  subsets (`SqlClient`, `ChildBlocksClient`, `SearchClient`, `HPathClient`);
  write-side `TransactClient` and flow subsets stay internal to
  `WriteKernelClient` (exported behind `./write`), which composes only the write
  flows' subsets plus `getVersion` — not `SearchClient`. No endpoint is
  re-wrapped; each flow declares only the subset it consumes.
- `walk.ts` — document-order `getChildBlocks` walk and recursion policy; never
  SQL enumeration. `WalkedTree` carries the truncation split.
- `containers.ts` — `TARGETABLE_CONTAINER_TYPES` (frozen) is the public
  targetability set; internal `KERNEL_CONTAINER_TYPES` adds `tabs` and feeds the
  walk's recursion gate.
- `heading.ts` — heading judgments over a walk plus pure pre-mutation
  `resolveHeadingTarget` (no client).
- `search.ts` — per-box search fan-out (`keywordSearchBoxes`); report-only,
  never a refusal.
- `outline.ts` — canonical extended-outline notation over a walk; pure
  projection, serving policy stays with the consumer.
- `fresh.ts` — fresh-content judgment (`judgeFreshOverWalk`, `contentHash`);
  internal to the write primitives, surface types ride `./write`.
- `byId.ts` / `titleGuard.ts` — report-only reads, never refuse;
  `scopingRefusalOf` and `foreignRefusalOf` are pure refusal projections homed
  beside their arms. `hPathByID` reads the live tree synchronously (the doc-move
  judgment's ground truth; blocks index lags), and `sqlString` is the only way
  ids/titles enter SQL.
- `refs.ts` — refs-graph read (`backlinkCheck`); report-only and advisory — the
  refs index converges asynchronously behind a write.
- `stmtKind.ts` — the SQL statement heads' single home; the public face is
  `statementKind` on `./testing`.
- `sql.ts` — shared SQL string escaping (`sqlString`).
- `body.ts` — stored body read (`docBody` standalone stitch, `readDoc` unified
  walk+body read): one joiner, one omitted-empty policy, rows alongside body.
- `placement.ts` — section rule and append/move anchors derived from it, pure
  over the walk; flow seams (`sectionSubjectOf`, `cascadeDescendantsOf`) sit
  off-barrel on the internal allow-list.
- `receipt.ts` — post-mutation receipt projections: `sectionOwnerOf` (internal;
  refuses incomplete walks pre-mutation-style) and `orphanedMembersOf` (read
  barrel; post-ack unconfirmed family).
- `notebooks.ts` — notebook-resolution judgment; pure over a held read, no
  client.
- `failure.ts` — shared pre-judgment taxonomy: `MutationFailure` ladder,
  `refuseDrift`, `catchMutation` / `catchVerification`, and `causeOf` +
  `KernelCause` (classification half of the layer-1 identity surface). The
  mutation-phase classifier maps transport failures, HTTP 5xx, and unusable 2xx
  to `transport-unverified` before payload interpretation; the two-arg
  `catchMutation` attaches the batched route's judged set to both
  outcome-unknown arms (`JudgedKernelRefusal`, `JudgedTransportFailure`).
  Auth/429 policy is phase-split, both halves justified on its docstrings.
- `convergence.ts` — shared async-index poll loop and fixed retry table
  (`verifyWithinWindow`, `withVerifyWindow`, `VERIFY_RETRY_DELAYS_MS`); internal
  seam, rides no barrel.
- `version.ts` — kernel pin (`PINNED_SIYUAN_VERSION`), narrow probe verdict, and
  `probeKernel`; rethrows kernel errors.
- `authLock.ts` — auth-lock schedule (`authLockSeconds`) and consumer-side dodge
  reducer (`authLockDodge`, `AUTH_DODGE_THRESHOLD`, `authDodgeTripped`), beside
  the pin.
- `create.ts` — guarded-create core: client-side NodeID minter (`newDocId`),
  trimmed-empty title preflight, `commitState`-primary structured failure
  classifier (outcome-unknown responses deferred to the shared classifier before
  the data shape guard), 200 response shape guard, and blocks-index visibility
  poll over the convergence window. Arm shapes and kernel facts are on its
  docstring.
- `insert.ts` — verified insert: the anchor-addressed mutation, pre-write
  provenance gates, and the insert-landed predicate shared by every insert
  consumer (kernel facts and arms on its docstring).
- `edit.ts` — verified edit: walk-vs-walk landed judgment and the edit-only
  `absent-target` guard (watched fields and coverage limits on its docstring).
- `move.ts` — verified block/doc moves and two-route `moveVerified` dispatch.
  Fold-blind rule it structurally enforces (stated here because no single module
  owns it): _a move target must not be a section-bearing heading unless the
  operation is explicitly section-scoped_ — never the append/replace anchors,
  which legitimately address section-bearing headings. The dispatch routes every
  heading row (memberless or not) to the section sequence; the per-id core's
  incomplete-source-walk refusal is the second gate.
- `moveSection.ts` / `moveSectionPlan.ts` — verified section move: pure plan
  (gates, group refusals, codec — the plan header is the canonical kernel-fact
  statement), batched transport, and landed judgment beside the outcome union.
  No fresh-content guard: a move destroys nothing; misplacement is judged, not
  pre-gated.
- `sectionDeleteCore.ts` / `deleteSection.ts` / `replace.ts` — batched
  section-delete core (plan/apply split; `includeHeading` is plan-phase only; no
  probe — each sequence gates drift at its first-mutation position) and its
  consumers: verified section delete and replace-section sequence (plan before
  insert, drift refused at entry and again inside the insert leg, idempotent).
  The three batched sequences' outcome unions are phase-explicit (`refused` /
  `unverified` / `judged`), so retry safety keys on the discriminant, not a kind
  list (arm semantics on each union and `batch.ts`).
- `batch.ts` — batched-route foundation, judgment-free: `transactThenWalk`.
  Transport-phase facts and the ≥32-op bulk path's single-tree constraint live
  on its docstring; internal to the write path, on the internal allow-list.
- `delete.ts` — verified block/doc deletes; both gate caller provenance, and the
  doc delete's receipt itemizes every lost block without a landing judgment.
- `index.ts` / `testing.ts` — read and test-seam barrels described in the
  public-API bullets above.
- `write.ts` — write barrel: every write verdict is a closed union carrying
  evidence, never prose (the consumer words the result), composed over the
  shared ladder declared once in `failure.ts`.
- **Auth-lock dodge:** any authed call into an active lock on the API-token
  bucket for this IP re-arms it — never retry into a lock; wait it out using the
  exported `authLockSeconds` schedule and the `authLockDodge` reducer beside it
  (the consumer's circuit breaker is that reducer plus session-lifetime state).
- Comments carry the kernel-coupled rationale (why a pin exists, why a shape is
  safe). Keep them when editing.

## Release

`npm run release:patch|minor|major` delegates to
`node-repo-tooling release . <bump>`; for an explicit version run
`npx node-repo-tooling release . x.y.z`. It commits, tags, packs, publishes to
npm, and pushes `main` + tag. It requires a clean `main` at `origin/main`, a
`prepublishOnly` gate (the target's quality gate), a normalized `CHANGELOG.md`
with non-empty `[Unreleased]` entries under approved `###` sections,
`CHANGELOG.md` in `package.json` `files`, and no `file:` dependency specs. Use
`--dry-run` to rehearse or `--stage` when npm 2FA requires staged publish
approval. Live suites are not part of the release gate.
