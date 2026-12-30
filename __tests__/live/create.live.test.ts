// Live guarded-create pins — the ID-addressed create contract, its commit-phase
// classifications, and title/parent refusal plus notebook readiness behavior,
// each falsified against the real pinned kernel. Opt-in with
// SIYUAN_INTEGRATION=1, never in CI.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SiYuanApiError, SiYuanKernelClient } from "siyuan-kernel-api";
import {
	findTitleMatches,
	probeKernel,
	rootEcho,
	type KernelProbeResult,
} from "siyuan-kernel-primitives";
import { createDocVerified } from "siyuan-kernel-primitives/write";
import { newDocId } from "../../create.js";
import { sqlString } from "../../sql.js";
import { walkBlockTree } from "../../walk.js";
import {
	INTEGRATION,
	LIVE_TIMEOUT,
	TOKEN,
	rawKernelCall,
	setupFixtures,
	waitNotebookReady,
	type LiveFixtures,
} from "./harness.js";
import { expectCreated } from "./writeHelpers.js";
import { NODE_ID } from "../nodeId.js";

/** Catch a typed-client rejection and assert the layer-1 error class. */
async function apiErrorOf(promise: Promise<unknown>): Promise<SiYuanApiError> {
	let caught: unknown;
	try {
		await promise;
	} catch (err) {
		caught = err;
	}
	expect(caught).toBeInstanceOf(SiYuanApiError);
	return caught as SiYuanApiError;
}

describe.skipIf(!INTEGRATION || TOKEN === "")(
	"guarded-create live pins",
	() => {
		let fixtures: LiveFixtures;
		let client: SiYuanKernelClient;
		let probe: KernelProbeResult;
		let boxId: string;

		beforeAll(async () => {
			fixtures = await setupFixtures();
			client = fixtures.client;
			// The session-start probe, produced by the real probeKernel.
			probe = await probeKernel(client);
			expect(probe.verdict).toBe("ok");
			boxId = fixtures.notebookIds.fixtureA;
		}, LIVE_TIMEOUT);

		afterAll(async () => {
			if (fixtures === undefined) return;
			await fixtures.teardown();
		}, LIVE_TIMEOUT);

		// -------------------------------------------------------------------
		// Guarded-create core
		// -------------------------------------------------------------------

		it(
			"createDocVerified creates at root with explicit null parentID and stamps updated from the ID prefix",
			async () => {
				const result = await expectCreated(client, probe, {
					boxId,
					title: "verified create live",
					body: "verified body",
				});
				// The client-minted NodeID is the response's id; its first 14
				// characters are the kernel-derived `updated` timestamp.
				expect(result.docId).toMatch(NODE_ID);
				expect(result.content).toBe("verified create live");
				expect(result.hpath).toBe("/verified create live");
				// displayPath === getHPathByID for ordinary titles, from the tree.
				expect(await client.getHPathByID(result.docId)).toBe(result.hpath);
				// The blocks row the poll certified exists and carries updated from
				// the ID prefix.
				// pi-lens-ignore: sql-injection
				const rows = await client.query(
					`SELECT updated FROM blocks WHERE box = ${sqlString(boxId)} AND id = ${sqlString(result.docId)} AND type = 'd'`,
				);
				expect(rows).toHaveLength(1);
				expect(String(rows[0]!.updated)).toBe(result.docId.slice(0, 14));
				const echo = await rootEcho(client, boxId, result.docId);
				expect(echo).toEqual({
					docId: result.docId,
					title: result.content,
					hpath: result.hpath,
				});
			},
			LIVE_TIMEOUT,
		);

		it(
			"nested and chained creates address parents by ID immediately — no readiness wait between calls",
			async () => {
				const parent = await expectCreated(client, probe, {
					boxId,
					title: "chained parent live",
					body: "parent body",
				});
				// Metadata commits synchronously: the child create resolves the
				// just-created parent by ID with no poll.
				const child = await expectCreated(client, probe, {
					boxId,
					title: "chained child live",
					body: "child body",
					parentId: parent.docId,
				});
				expect(child.hpath).toBe("/chained parent live/chained child live");
				expect(await client.getHPathByID(child.docId)).toBe(child.hpath);
				const grandchild = await expectCreated(client, probe, {
					boxId,
					title: "chained grandchild live",
					body: "grandchild body",
					parentId: child.docId,
				});
				expect(grandchild.hpath).toBe(
					"/chained parent live/chained child live/chained grandchild live",
				);
			},
			LIVE_TIMEOUT,
		);

		it(
			"duplicate titles under one parent are accepted with the same display path",
			async () => {
				const parent = await expectCreated(client, probe, {
					boxId,
					title: "dup parent live",
					body: "parent body",
				});
				const first = await expectCreated(client, probe, {
					boxId,
					title: "dup child live",
					body: "first body",
					parentId: parent.docId,
				});
				const second = await expectCreated(client, probe, {
					boxId,
					title: "dup child live",
					body: "second body",
					parentId: parent.docId,
				});
				expect(first.docId).not.toBe(second.docId);
				expect(first.hpath).toBe("/dup parent live/dup child live");
				expect(second.hpath).toBe(first.hpath);
			},
			LIVE_TIMEOUT,
		);

		it(
			"invalid, missing, foreign, non-doc, and deleted parents refuse as create-refused parentUnavailable",
			async () => {
				const expectParentUnavailable = async (
					parentId: string,
					label: string,
				): Promise<void> => {
					const outcome = await createDocVerified(client, probe, {
						boxId,
						title: `orphan ${label} live`,
						body: "orphan body",
						parentId,
					});
					expect(outcome, label).toMatchObject({
						kind: "create-refused",
						reason: "parentUnavailable",
						stage: "source",
					});
					if (outcome.kind !== "create-refused") return;
					expect(outcome.message.length, label).toBeGreaterThan(0);
				};

				await expectParentUnavailable("not-a-node-id", "invalid");
				await expectParentUnavailable("20000101000000-zzzzzzz", "missing");

				const foreignParent = await expectCreated(client, probe, {
					boxId: fixtures.notebookIds.fixtureB,
					title: "foreign parent live",
					body: "parent body",
				});
				await expectParentUnavailable(foreignParent.docId, "foreign");

				const docWithPara = await expectCreated(client, probe, {
					boxId,
					title: "non-doc parent source live",
					body: "para body",
				});
				const para = (
					await walkBlockTree(client, docWithPara.docId)
				).blocks.find((b) => b.type === "p");
				expect(para).toBeDefined();
				await expectParentUnavailable(para!.id, "non-doc");

				const deletedParent = await expectCreated(client, probe, {
					boxId,
					title: "deleted parent live",
					body: "parent body",
				});
				await client.removeDocByID(deletedParent.docId);
				await expectParentUnavailable(deletedParent.docId, "deleted");
			},
			LIVE_TIMEOUT,
		);

		it(
			"sequential parent rename and move are accepted — the child lands under the parent's current location",
			async () => {
				const parent = await expectCreated(client, probe, {
					boxId,
					title: "moving parent live",
					body: "parent body",
				});
				await client.renameDocByID(parent.docId, "renamed parent live");
				const renamedChild = await expectCreated(client, probe, {
					boxId,
					title: "renamed child live",
					body: "child body",
					parentId: parent.docId,
				});
				expect(renamedChild.hpath).toBe(
					"/renamed parent live/renamed child live",
				);

				const dest = await expectCreated(client, probe, {
					boxId,
					title: "move dest live",
					body: "dest body",
				});
				await client.moveDocsByID({
					fromIDs: [parent.docId],
					toID: dest.docId,
				});
				const movedChild = await expectCreated(client, probe, {
					boxId,
					title: "moved child live",
					body: "child body",
					parentId: parent.docId,
				});
				expect(movedChild.hpath).toBe(
					"/move dest live/renamed parent live/moved child live",
				);
				expect(await client.getHPathByID(movedChild.docId)).toBe(
					movedChild.hpath,
				);
			},
			LIVE_TIMEOUT,
		);

		it(
			"a stale expectedParentRevision refuses with planChanged through the raw endpoint",
			async () => {
				const parentId = newDocId();
				const created = await client.createDocByParent({
					notebook: boxId,
					parentID: null,
					id: parentId,
					title: { format: "plain", text: "plan parent live" },
					markdown: "",
				});
				const staleRevision = created.document.revision;
				await client.renameDocByID(parentId, "plan parent renamed live");
				const res = await rawKernelCall("/api/filetree/createDocByParent", {
					notebook: boxId,
					parentID: parentId,
					id: newDocId(),
					title: { format: "plain", text: "stale plan child live" },
					markdown: "",
					expectedParentRevision: staleRevision,
				});
				expect(res.status).toBe(200);
				expect(res.body).toMatchObject({
					code: -1,
					data: {
						reason: "planChanged",
						commitState: "none",
						stage: "source",
						completed: [],
					},
				});
			},
			LIVE_TIMEOUT,
		);

		it(
			"duplicate document and notebook ID collisions are documentIDConflict none refusals",
			async () => {
				const existingId = newDocId();
				await client.createDocByParent({
					notebook: boxId,
					parentID: null,
					id: existingId,
					title: { format: "plain", text: "conflict seed live" },
					markdown: "",
				});
				for (const id of [existingId, boxId]) {
					const duplicate = await apiErrorOf(
						client.createDocByParent({
							notebook: boxId,
							parentID: null,
							id,
							title: { format: "plain", text: `dup id live ${id}` },
							markdown: "",
						}),
					);
					expect(duplicate.data).toMatchObject({
						reason: "documentIDConflict",
						commitState: "none",
						stage: "source",
						completed: [],
					});
				}
			},
			LIVE_TIMEOUT,
		);

		it(
			"an invalid document ID is a bare code:-1 rejection with null data (pre-source)",
			async () => {
				const invalidId = await apiErrorOf(
					client.createDocByParent({
						notebook: boxId,
						parentID: null,
						id: "not-a-node-id",
						title: { format: "plain", text: "bad id live" },
						markdown: "",
					}),
				);
				expect(invalidId.status).toBe(200);
				expect(invalidId.code).toBe(-1);
				expect(invalidId.data).toBeNull();
			},
			LIVE_TIMEOUT,
		);

		it(
			"a depth-capped create refuses create-refused writeFailed none with the kernel message preserved",
			async () => {
				let parentId: string | null = null;
				for (let depth = 1; depth <= 7; depth++) {
					const id = newDocId();
					await client.createDocByParent({
						notebook: boxId,
						parentID: parentId,
						id,
						title: { format: "plain", text: `depth ${depth} live` },
						markdown: "",
					});
					parentId = id;
				}
				const raw = await rawKernelCall("/api/filetree/createDocByParent", {
					notebook: boxId,
					parentID: parentId,
					id: newDocId(),
					title: { format: "plain", text: "depth 8 raw live" },
					markdown: "",
				});
				const kernelMessage = (raw.body as { msg?: string }).msg;
				expect(kernelMessage).toBeTruthy();
				const outcome = await createDocVerified(client, probe, {
					boxId,
					title: "depth 8 live",
					body: "depth body",
					parentId: parentId!,
				});
				expect(outcome).toEqual({
					kind: "create-refused",
					reason: "writeFailed",
					stage: "source",
					message: kernelMessage,
				});
			},
			LIVE_TIMEOUT,
		);

		it(
			"a fresh notebook either refuses indexUnavailable pre-source and retries after readiness, or is already ready",
			async () => {
				const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
				const fresh = await client.createNotebook(`kbpr-it-fresh-${stamp}`);
				try {
					const first = await createDocVerified(client, probe, {
						boxId: fresh.id,
						title: "fresh notebook doc live",
						body: "fresh body",
					});
					if (first.kind === "create-refused") {
						// The readiness gate refuses pre-source; retry after the typed
						// readiness probe turns ready.
						expect(first.reason).toBe("indexUnavailable");
						expect(first.stage).toBe("source");
						expect(first.message.length).toBeGreaterThan(0);
						await waitNotebookReady(client, fresh.id);
						await expectCreated(client, probe, {
							boxId: fresh.id,
							title: "fresh notebook doc live",
							body: "fresh body",
						});
					} else {
						// Best-effort: the background build may already have finished.
						expect(first.kind).toBe("created");
					}
				} finally {
					await client.removeNotebook(fresh.id);
				}
			},
			LIVE_TIMEOUT,
		);

		it(
			"a box-doc parent is normalised to the logical root when box-doc mode is enabled",
			async (ctx) => {
				const list = await client.listNotebooks();
				if (!list.boxDocEnabled) {
					ctx.skip();
					return;
				}
				const result = await expectCreated(client, probe, {
					boxId,
					title: "box doc child live",
					body: "box body",
					parentId: boxId,
				});
				// The box-doc parent behaves as the logical root: depth 1, no
				// parent segment.
				expect(result.hpath).toBe("/box doc child live");
			},
			LIVE_TIMEOUT,
		);

		it(
			"the 512-rune boundary mints verbatim and 513 runes, dot segments, control characters, and padded titles refuse invalidTitle",
			async () => {
				const boundary = "x".repeat(512);
				const result = await expectCreated(client, probe, {
					boxId,
					title: boundary,
					body: "boundary body",
				});
				expect(result.content).toBe(boundary);
				expect(result.hpath).toBe(`/${boundary}`);
				const matches = await findTitleMatches(client, boxId, boundary);
				expect(matches.kind).toBe("duplicate");
				expect(matches.rows[0]!.root_id).toBe(result.docId);

				for (const title of [
					"y".repeat(513),
					".",
					"..",
					"tab\tsep live",
					"line\u2028sep live",
					" padded live title ",
				]) {
					const outcome = await createDocVerified(client, probe, {
						boxId,
						title,
						body: "rejected body",
					});
					expect(outcome, JSON.stringify(title.slice(0, 16))).toMatchObject({
						kind: "create-refused",
						reason: "invalidTitle",
						stage: "validate",
					});
					if (outcome.kind !== "create-refused") return;
					expect(outcome.message.length).toBeGreaterThan(0);
				}
			},
			LIVE_TIMEOUT,
		);

		it(
			"a slash title is stored verbatim with an ambiguous displayPath",
			async () => {
				const result = await expectCreated(client, probe, {
					boxId,
					title: "slash/title live",
					body: "slash body",
				});
				expect(result.content).toBe("slash/title live");
				// displayPath renders the slash verbatim, so it reads like a nested
				// path while the document is a root child.
				expect(result.hpath).toBe("/slash/title live");
				expect(await client.getHPathByID(result.docId)).toBe(result.hpath);
			},
			LIVE_TIMEOUT,
		);

		it(
			"the kernel's empty-title fallback and unsupported title format are raw-endpoint facts",
			async () => {
				const emptyId = newDocId();
				const empty = await rawKernelCall("/api/filetree/createDocByParent", {
					notebook: boxId,
					parentID: null,
					id: emptyId,
					title: { format: "plain", text: "" },
					markdown: "empty title body",
				});
				expect(empty.status).toBe(200);
				const emptyBody = empty.body as {
					code: number;
					data: {
						id: string;
						document: {
							title: { text: string; empty: boolean };
							displayPath: string;
						};
					};
				};
				expect(emptyBody.code).toBe(0);
				expect(emptyBody.data.id).toBe(emptyId);
				expect(emptyBody.data.document.title.empty).toBe(true);
				expect(emptyBody.data.document.title.text.length).toBeGreaterThan(0);
				expect(emptyBody.data.document.displayPath).toBe(
					`/${emptyBody.data.document.title.text}`,
				);

				const format = await rawKernelCall("/api/filetree/createDocByParent", {
					notebook: boxId,
					parentID: null,
					id: newDocId(),
					title: { format: "inline-ast", text: "format live" },
					markdown: "",
				});
				expect(format.body).toMatchObject({
					code: -1,
					data: {
						reason: "unsupportedTitleFormat",
						commitState: "none",
						stage: "validate",
						completed: [],
					},
				});
			},
			LIVE_TIMEOUT,
		);

		it(
			"a post-commit template failure carries commitState committed and the preserved id",
			async () => {
				const candidateId = newDocId();
				const res = await rawKernelCall("/api/filetree/createDocByParent", {
					notebook: boxId,
					parentID: null,
					id: candidateId,
					title: { format: "plain", text: "template fail live" },
					markdown: "",
					docCreateTemplatePath: "missing-template-live.md",
				});
				expect(res.body).toMatchObject({
					code: -1,
					data: {
						reason: "writeFailed",
						commitState: "committed",
						id: candidateId,
						stage: "template",
						completed: ["source", "sort"],
					},
				});
				expect(await client.getHPathByID(candidateId)).toBe(
					"/template fail live",
				);
			},
			LIVE_TIMEOUT,
		);
	},
);
