// Unit cases for the guarded-create core: ID-addressed creation, the NodeID
// minter, the structured failure classifier, the post-response shape guard,
// and the blocks-index poll arms, over the stubbed kernel.
import { describe, expect, it } from "vitest";
import {
	SiYuanApiError,
	SiYuanAuthError,
	SiYuanNetworkError,
	SiYuanRateLimitError,
	SiYuanTimeoutError,
	type CreatedDocumentData,
} from "siyuan-kernel-api";
import { withVerifyWindow } from "../convergence.js";
import {
	createDocVerified,
	newDocId,
	type CreateDocOutcome,
	type DocumentMismatch,
} from "../create.js";
import { STMT_HEADS } from "../stmtKind.js";
import { NODE_ID } from "./nodeId.js";
import {
	collapseWindow,
	createdDocumentData,
	okProbe,
	stubClient,
	type CreateDocByParentParams,
	type StubRoutes,
} from "./writeStub.js";

const base = { boxId: "nb-r", title: "Docker Networking", body: "some body" };
const indexRow = [{ id: "row" }];

function indexedQuery(stmt: string): Record<string, unknown>[] {
	return stmt.startsWith(STMT_HEADS["root-echo"]) ? indexRow : [];
}

function stub(overrides: StubRoutes = {}) {
	return stubClient({ query: indexedQuery, ...overrides });
}

function mintOf(calls: { method: string; args: unknown }[]) {
	const call = calls.find((c) => c.method === "createDocByParent");
	expect(call).toBeDefined();
	return call!.args as CreateDocByParentParams;
}

function queries(calls: { method: string; args: unknown }[]) {
	return calls.filter((c) => c.method === "query");
}

describe("newDocId", () => {
	it("formats local time with zero-padded fields and a zero-padded suffix", () => {
		const now = new Date(2024, 0, 2, 3, 4, 5);
		expect(newDocId(now, () => 0)).toBe("20240102030405-0000000");
		expect(newDocId(now, () => 35)).toBe("20240102030405-000000z");
		expect(newDocId(now, () => 36)).toBe("20240102030405-0000010");
		expect(newDocId(now)).toMatch(NODE_ID);
	});

	it("encodes the maximum suffix value", () => {
		const now = new Date(2024, 11, 31, 23, 59, 59);
		expect(newDocId(now, () => 36 ** 7 - 1)).toBe("20241231235959-zzzzzzz");
	});
});

describe("createDocVerified", () => {
	it("refuses a trimmed-empty title before any kernel call as payload-free mint-title", async () => {
		for (const title of ["", "   ", "\t\n"]) {
			const { client, calls } = stub({
				createError: new SiYuanApiError(400, -1, "no mint expected"),
			});
			const outcome = await createDocVerified(client, okProbe, {
				...base,
				title,
			});
			expect(outcome).toEqual({ kind: "mint-title" });
			expect(calls).toEqual([]);
		}
	});

	it("submits the root wire shape with explicit null parentID and the plain title verbatim", async () => {
		const { client, calls } = stub();
		const outcome: CreateDocOutcome = await createDocVerified(
			client,
			okProbe,
			base,
		);
		const mint = mintOf(calls);
		expect(mint).toMatchObject({
			notebook: "nb-r",
			parentID: null,
			title: { format: "plain", text: "Docker Networking" },
			markdown: "some body",
		});
		expect(Object.keys(mint).sort()).toEqual([
			"id",
			"markdown",
			"notebook",
			"parentID",
			"title",
		]);
		expect(mint.id).toMatch(NODE_ID);
		expect(outcome).toEqual({
			kind: "created",
			docId: mint.id,
			content: "Docker Networking",
			hpath: "/Docker Networking",
		});
		const query = calls.find((c) => c.method === "query");
		const stmt = String(query?.args);
		expect(stmt).toContain(STMT_HEADS["root-echo"]);
		expect(stmt).toContain(`id = '${mint.id}'`);
	});

	it("addresses a nested parent by ID and maps the response DocumentPath", async () => {
		const { client, calls } = stub({
			createDocByParent: (params) => ({
				id: params.id,
				document: {
					notebook: params.notebook,
					id: params.id,
					parentID: params.parentID,
					path: `/Parent/${params.id}.sy`,
					title: {
						format: "plain",
						text: params.title.text,
						empty: false,
					},
					segments: [],
					depth: 2,
					displayPath: `/Parent/${params.title.text}`,
					revision: "rev-2",
				},
			}),
		});
		const outcome = await createDocVerified(client, okProbe, {
			...base,
			parentId: "d-parent",
		});
		const mint = mintOf(calls);
		expect(mint.parentID).toBe("d-parent");
		expect(outcome).toEqual({
			kind: "created",
			docId: mint.id,
			content: "Docker Networking",
			hpath: "/Parent/Docker Networking",
		});
		// No preflight parent lookup: the only query is the index poll.
		expect(queries(calls)).toHaveLength(1);
	});

	it("polls the blocks index until the row lands inside the convergence window", async () => {
		let attempts = 0;
		const { client, calls } = stub({
			query: (stmt) => {
				if (!stmt.startsWith(STMT_HEADS["root-echo"])) return [];
				attempts += 1;
				return attempts < 2 ? [] : indexRow;
			},
		});
		const outcome = await withVerifyWindow([0, 0], () =>
			createDocVerified(client, okProbe, base),
		);
		expect(outcome).toEqual({
			kind: "created",
			docId: mintOf(calls).id,
			content: "Docker Networking",
			hpath: "/Docker Networking",
		});
		expect(attempts).toBe(2);
	});

	it("submits non-empty titles verbatim without client-side validation — kernel owns legality", async () => {
		for (const title of ["a/b", "  padded title  "]) {
			const { client, calls } = stub();
			const outcome = await createDocVerified(client, okProbe, {
				...base,
				title,
			});
			expect(outcome.kind).toBe("created");
			expect(mintOf(calls).title.text).toBe(title);
		}
	});

	it("classifies a structured none refusal with its reason, stage, and kernel msg verbatim", async () => {
		const { client, calls } = stub({
			createError: new SiYuanApiError(200, -1, "index not ready", {
				reason: "indexUnavailable",
				commitState: "none",
				stage: "validate",
				completed: [],
			}),
		});
		const outcome = await createDocVerified(client, okProbe, base);
		expect(outcome).toEqual({
			kind: "create-refused",
			reason: "indexUnavailable",
			stage: "validate",
			message: "index not ready",
		});
		expect(queries(calls)).toEqual([]);
	});

	it("falls back to the decorated layer-1 message when the kernel msg is absent", async () => {
		const err = new SiYuanApiError(200, -1, undefined, {
			reason: "parentUnavailable",
			commitState: "none",
			stage: "validate",
			completed: [],
		});
		const { client } = stub({ createError: err });
		const outcome = await createDocVerified(client, okProbe, base);
		expect(outcome).toEqual({
			kind: "create-refused",
			reason: "parentUnavailable",
			stage: "validate",
			message: err.message,
		});
	});

	it("classifies a committed failure with the kernel-confirmed docId", async () => {
		const { client, calls } = stub({
			createError: new SiYuanApiError(200, -1, "boom", {
				reason: "writeFailed",
				commitState: "committed",
				id: "d-kernel",
				stage: "source",
				completed: ["source"],
			}),
		});
		const outcome = await createDocVerified(client, okProbe, base);
		expect(outcome).toEqual({
			kind: "create-committed",
			docId: "d-kernel",
			reason: "writeFailed",
			stage: "source",
			completed: ["source"],
			message: "boom",
		});
		expect(queries(calls)).toEqual([]);
	});

	it("falls back to the minted ID when a committed failure carries no id", async () => {
		const { client, calls } = stub({
			createError: new SiYuanApiError(200, -1, "boom", {
				reason: "writeFailed",
				commitState: "committed",
				stage: "source",
				completed: ["source"],
			}),
		});
		const outcome = await createDocVerified(client, okProbe, base);
		expect(outcome).toEqual({
			kind: "create-committed",
			docId: mintOf(calls).id,
			reason: "writeFailed",
			stage: "source",
			completed: ["source"],
			message: "boom",
		});
	});

	it("classifies a structured unknown failure with mintedId and runs no follow-up read", async () => {
		const { client, calls } = stub({
			createError: new SiYuanApiError(200, -1, "partial", {
				reason: "writeFailed",
				commitState: "unknown",
				stage: "source",
				completed: [],
			}),
		});
		const outcome = await createDocVerified(client, okProbe, base);
		expect(outcome).toEqual({
			kind: "create-unknown",
			mintedId: mintOf(calls).id,
			message: "partial",
			reason: "writeFailed",
			stage: "source",
			completed: [],
		});
		expect(queries(calls)).toEqual([]);
	});

	it("keeps committed/unknown phases when auxiliary failure fields are malformed", async () => {
		const cases: {
			name: string;
			data: unknown;
			expected: (mintedId: string) => CreateDocOutcome;
		}[] = [
			{
				name: "unknown reason + missing completed",
				data: {
					reason: "futureReason",
					commitState: "committed",
					id: "d-kernel",
					stage: "source",
				},
				expected: () => ({
					kind: "create-committed",
					docId: "d-kernel",
					reason: null,
					stage: "source",
					completed: [],
					message: "boom",
				}),
			},
			{
				name: "empty id, malformed stage, and completed",
				data: {
					reason: "writeFailed",
					commitState: "committed",
					id: "",
					stage: 9,
					completed: "source",
				},
				expected: (mintedId) => ({
					kind: "create-committed",
					docId: mintedId,
					reason: "writeFailed",
					stage: null,
					completed: [],
					message: "boom",
				}),
			},
			{
				name: "unknown phase with no auxiliary evidence",
				data: { commitState: "unknown" },
				expected: (mintedId) => ({
					kind: "create-unknown",
					mintedId,
					message: "boom",
					reason: null,
					stage: null,
					completed: [],
				}),
			},
		];
		for (const { name, data, expected } of cases) {
			const { client, calls } = stub({
				createError: new SiYuanApiError(200, -1, "boom", data),
			});
			const outcome = await createDocVerified(client, okProbe, base);
			expect(outcome, name).toEqual(expected(mintOf(calls).id));
			expect(queries(calls), name).toEqual([]);
		}
	});

	it("classifies outcome-unknown API responses as transport-unverified with mintedId before the shape guard", async () => {
		const errors = [
			new SiYuanApiError(200),
			new SiYuanApiError(500, -1, "panic", null),
			new SiYuanApiError(502),
			new SiYuanApiError(500, -1, "boom", {
				reason: "writeFailed",
				commitState: "committed",
				id: "d-x",
				stage: "source",
				completed: ["source"],
			}),
		];
		for (const err of errors) {
			const { client, calls } = stub({ createError: err });
			const outcome = await createDocVerified(client, okProbe, base);
			expect(outcome).toEqual({
				kind: "transport-unverified",
				detail: err.message,
				mintedId: mintOf(calls).id,
			});
			expect(queries(calls)).toEqual([]);
		}
	});

	it("falls through to catchMutation for no-data and unrecognized rejection payloads", async () => {
		const cases = [
			{
				name: "null data",
				err: new SiYuanApiError(200, -1, "invalid id", null),
				expected: {
					kind: "kernel-refused",
					message: "SiYuan API error (HTTP 200, code -1: invalid id)",
				},
			},
			{
				name: "absent data",
				err: new SiYuanApiError(200, -1, "decode error"),
				expected: {
					kind: "kernel-refused",
					message: "SiYuan API error (HTTP 200, code -1: decode error)",
				},
			},
			{
				name: "CheckReadonly data",
				err: new SiYuanApiError(200, -1, "readonly", { closeTimeout: 5 }),
				expected: {
					kind: "kernel-refused",
					message: "SiYuan API error (HTTP 200, code -1: readonly)",
				},
			},
			{
				name: "partial shape",
				err: new SiYuanApiError(200, -1, "partial shape", {
					reason: "invalidTitle",
				}),
				expected: {
					kind: "kernel-refused",
					message: "SiYuan API error (HTTP 200, code -1: partial shape)",
					reason: "invalidTitle",
				},
			},
			{
				name: "unknown reason",
				err: new SiYuanApiError(200, -1, "unknown reason", {
					reason: "futureReason",
					commitState: "none",
					stage: "validate",
					completed: [],
				}),
				expected: {
					kind: "kernel-refused",
					message: "SiYuan API error (HTTP 200, code -1: unknown reason)",
					reason: "futureReason",
				},
			},
			{
				name: "missing stage",
				err: new SiYuanApiError(200, -1, "missing stage", {
					reason: "indexUnavailable",
					commitState: "none",
				}),
				expected: {
					kind: "kernel-refused",
					message: "SiYuan API error (HTTP 200, code -1: missing stage)",
					reason: "indexUnavailable",
				},
			},
		];
		for (const { name, err, expected } of cases) {
			const { client, calls } = stub({ createError: err });
			const outcome = await createDocVerified(client, okProbe, base);
			expect(outcome, name).toEqual(expected);
			expect(queries(calls), name).toEqual([]);
		}
	});

	it("shape-guards a malformed 200 payload into post-commit DocumentMismatch, never a TypeError", async () => {
		const idMismatch = (
			mintedId: string,
			field: "document.id" | "data.id",
			actualId: string | null,
		): DocumentMismatch => ({
			kind: "document-mismatch",
			field,
			docId: mintedId,
			actualId,
		});
		const fieldMismatch = (
			mintedId: string,
			field: "title.text" | "displayPath",
		): DocumentMismatch => ({
			kind: "document-mismatch",
			field,
			docId: mintedId,
		});
		const cases: {
			name: string;
			response: (params: CreateDocByParentParams) => unknown;
			expected: (mintedId: string) => DocumentMismatch;
		}[] = [
			{
				name: "non-object payload",
				response: () => null,
				expected: (mintedId) => idMismatch(mintedId, "document.id", null),
			},
			{
				name: "missing document",
				response: (params) => ({ id: params.id }),
				expected: (mintedId) => idMismatch(mintedId, "document.id", null),
			},
			{
				name: "non-string document.id",
				response: (params) => {
					const response = createdDocumentData(params);
					return {
						...response,
						document: { ...response.document, id: 7 },
					};
				},
				expected: (mintedId) => idMismatch(mintedId, "document.id", null),
			},
			{
				name: "document.id mismatch",
				response: (params) => {
					const response = createdDocumentData(params);
					return {
						...response,
						document: { ...response.document, id: "d-other" },
					};
				},
				expected: (mintedId) => idMismatch(mintedId, "document.id", "d-other"),
			},
			{
				name: "data.id mismatch",
				response: (params) => ({
					...createdDocumentData(params),
					id: "d-other-data",
				}),
				expected: (mintedId) => idMismatch(mintedId, "data.id", "d-other-data"),
			},
			{
				name: "missing title.text",
				response: (params) => {
					const response = createdDocumentData(params);
					return {
						...response,
						document: {
							...response.document,
							title: { format: "plain", text: 7 },
						},
					};
				},
				expected: (mintedId) => fieldMismatch(mintedId, "title.text"),
			},
			{
				name: "missing displayPath",
				response: (params) => {
					const response = createdDocumentData(params);
					return {
						...response,
						document: { ...response.document, displayPath: undefined },
					};
				},
				expected: (mintedId) => fieldMismatch(mintedId, "displayPath"),
			},
		];
		for (const { name, response, expected } of cases) {
			const { client, calls } = stub({
				createDocByParent: (params) => response(params) as CreatedDocumentData,
			});
			const outcome = await createDocVerified(client, okProbe, base);
			expect(outcome, name).toEqual(expected(mintOf(calls).id));
			expect(queries(calls), name).toEqual([]);
		}
	});

	it("returns IndexUnconfirmed carrying the confirmed docId, content, and hpath when the blocks row never lands", async () => {
		const { client, calls } = stub({ query: () => [] });
		const outcome = await collapseWindow(() =>
			createDocVerified(client, okProbe, base),
		);
		expect(outcome).toEqual({
			kind: "index-unconfirmed",
			docId: mintOf(calls).id,
			content: "Docker Networking",
			hpath: "/Docker Networking",
		});
		expect(queries(calls).length).toBeGreaterThan(0);
	});

	it("maps a failed blocks-row read to verification-failed with docId and classifies post-ack auth/rate-limit", async () => {
		const errors = [
			{ err: new SiYuanNetworkError(), cause: { kind: "transport" } },
			{ err: new SiYuanTimeoutError(5000), cause: { kind: "transport" } },
			{ err: new SiYuanAuthError(401), cause: { kind: "auth", status: 401 } },
			{
				err: new SiYuanRateLimitError(429, 30),
				cause: { kind: "rate-limit", retryAfterSeconds: 30 },
			},
		];
		for (const { err, cause } of errors) {
			const { client, calls } = stub({
				query: () => {
					throw err;
				},
			});
			const outcome = await createDocVerified(client, okProbe, base);
			expect(outcome).toEqual({
				kind: "verification-failed",
				cause,
				detail: err.message,
				docId: mintOf(calls).id,
			});
		}
	});
});
