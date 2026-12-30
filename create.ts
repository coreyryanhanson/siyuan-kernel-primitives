// The guarded-create core — ID-addressed creation through the pinned
// kernel's `createDocByParent`: the client mints the doc id and submits a
// plain title; the kernel validates the title and resolves the parent under
// its create lock, commits metadata synchronously, and returns the document
// metadata and display-path projection.
//
// Trimmed-empty refusal is primitives policy: the kernel accepts an empty
// `title.text` and substitutes a localized fallback with `Empty: true`.
// Non-empty titles are submitted verbatim; the kernel owns every other title
// boundary — `.`/`..`, >512 runes, invalid UTF-8, and normalization-changing
// text reject as `invalidTitle`; non-plain formats as
// `unsupportedTitleFormat`; the kernel never truncates or strips. `/` is
// stored verbatim and records the document source version required for slash
// titles; `displayPath` renders it verbatim, so consumers own any narrower
// tool policy.
//
// The create lock owns parent resolution and the plan recheck
// (`parentUnavailable`/`planChanged`). Creation gates on notebook readiness
// under the same lock and refuses `indexUnavailable` + `commitState: "none"`
// before any source write; the flow never polls readiness itself.
//
// Failure routing: structured `data.commitState` is primary (`writeFailed` can
// occur in both phases) and carries `stage`/`completed`/`id` evidence; only
// recognized `committed`/`unknown` phases stay authoritative when auxiliary
// fields are malformed. Outcome-unknown responses (kernel HTTP 5xx, or 2xx
// without a usable success envelope) ride the shared `failure.ts` classifier
// as `transport-unverified` before the response shape guard. Unrecognized
// payloads fall through to the shared classifier (bare HTTP 200 `code:-1`
// rejections carry no structured data and are pre-source on the pinned
// kernel); structured-arm `message` uses the kernel `msg` with layer-1
// fallback. A malformed 200 success payload is post-commit `DocumentMismatch`,
// never a raw `TypeError`. The response proves the document exists, so the
// blocks-row poll is only the downstream SQL-index visibility guarantee
// (`IndexUnconfirmed` on exhaustion), and neither `create-unknown` nor a
// transport failure triggers a follow-up read.

import { randomInt } from "node:crypto";
import {
	SiYuanApiError,
	type CreatedDocumentData,
	type DocumentCreateReason,
} from "siyuan-kernel-api";
import { rootEcho } from "./byId.js";
import type { SqlClient } from "./client.js";
import type { KernelProbeResult } from "./version.js";
import { verifyWithinWindow } from "./convergence.js";
import {
	catchMutation,
	catchVerification,
	refuseDrift,
	type DriftFailure,
	type KernelRefusal,
	type TransportUnverified,
	type VerificationFailed,
} from "./failure.js";

/** Structural client subset the guarded create needs (tests stub it). The
 * write entry's WriteKernelClient extends this, so the createDocByParent
 * contract is declared exactly once. The SQL read serves only the
 * post-create blocks-row visibility poll; the response carries the
 * document metadata and display path (the doc id is the identity). */
export interface CreateKernelClient extends SqlClient {
	createDocByParent(params: {
		notebook: string;
		parentID: string | null;
		id: string;
		title: { format: "plain"; text: string };
		markdown: string;
	}): Promise<CreatedDocumentData>;
}

/** Mint a document ID from the caller's local clock, shaped like the
 * kernel's own generator (`YYYYMMDDHHMMSS-xxxxxxx`, 7 base-36 chars). The
 * kernel validates the NodeID pattern and derives `updated` (which also
 * feeds sibling ordering) from the first 14 characters, so the client
 * host's clock and timezone define `updated` and ordering — client and
 * kernel clocks must agree. The clock and suffix source are injectable for
 * deterministic tests; production callers rely on the defaults. */
export function newDocId(
	now: Date = new Date(),
	randomSuffix: () => number = () => randomInt(0, 36 ** 7),
): string {
	const stamp =
		String(now.getFullYear()).padStart(4, "0") +
		String(now.getMonth() + 1).padStart(2, "0") +
		String(now.getDate()).padStart(2, "0") +
		String(now.getHours()).padStart(2, "0") +
		String(now.getMinutes()).padStart(2, "0") +
		String(now.getSeconds()).padStart(2, "0");
	return `${stamp}-${randomSuffix().toString(36).padStart(7, "0")}`;
}

/** Structured `commitState: "none"` refusal — provably nothing applied.
 * `indexUnavailable` is retryable once the notebook's `indexState` is ready. */
export type CreateRefused = {
	kind: "create-refused";
	reason: DocumentCreateReason;
	stage: string;
	message: string;
};

/** Structured `commitState: "committed"` failure — the document exists
 * under `docId` (kernel id; minted-ID fallback) and must not be
 * blind-recreated. Recover by ID. `reason`/`stage` are `null` when
 * unrecognized/absent; `completed` defaults to `[]`. */
export type CreateCommitted = {
	kind: "create-committed";
	docId: string;
	reason: DocumentCreateReason | null;
	stage: string | null;
	completed: string[];
	message: string;
};

/** Structured `commitState: "unknown"` failure — whether a source write
 * landed is unknown. Carries the pre-submission `mintedId`; never
 * blind-retry. `reason`/`stage` are `null` when unrecognized/absent;
 * `completed` defaults to `[]`. */
export type CreateUnknown = {
	kind: "create-unknown";
	mintedId: string;
	message: string;
	reason: DocumentCreateReason | null;
	stage: string | null;
	completed: string[];
};

/** Failed post-response id/shape assert — post-commit evidence. `docId` is
 * the minted ID the create was addressed to. An id field carries the
 * mismatched/missing response id as `actualId` (`null` when absent or
 * non-string); a shape field carries no id comparison. */
export type DocumentMismatch =
	| {
			kind: "document-mismatch";
			field: "document.id" | "data.id";
			docId: string;
			actualId: string | null;
	  }
	| {
			kind: "document-mismatch";
			field: "title.text" | "displayPath";
			docId: string;
	  };

/** Exhausted blocks-row poll — the document exists; its SQL-index
 * visibility is unconfirmed. Never a blind recreate; use `docId`. */
export type IndexUnconfirmed = {
	kind: "index-unconfirmed";
	docId: string;
	content: string;
	hpath: string;
};

/** Outcome of the guarded create, as a closed union carrying the evidence
 * the consumer words itself from. Arm shapes and kernel facts are on the
 * module header and the arm types above / in failure.ts. */
export type CreateDocOutcome =
	| { kind: "created"; docId: string; content: string; hpath: string }
	| DriftFailure
	| { kind: "mint-title" }
	| CreateRefused
	| CreateCommitted
	| CreateUnknown
	| DocumentMismatch
	| IndexUnconfirmed
	| (TransportUnverified & { mintedId: string })
	| KernelRefusal
	| (VerificationFailed & { docId: string });

const DOCUMENT_CREATE_REASONS = {
	invalidTitle: true,
	parentUnavailable: true,
	planChanged: true,
	documentIDConflict: true,
	indexUnavailable: true,
	unsupportedTitleFormat: true,
	writeFailed: true,
} satisfies Record<DocumentCreateReason, true>;

function isDocumentCreateReason(value: unknown): value is DocumentCreateReason {
	return (
		typeof value === "string" && Object.hasOwn(DOCUMENT_CREATE_REASONS, value)
	);
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	return value as Record<string, unknown>;
}

function stringOf(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function isStringArray(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

/** Create-specific classification for a kernel-refused mutation: structured
 * payloads classify by `commitState`; anything else stays `kernel-refused`. */
function createFailureOutcome(
	err: SiYuanApiError,
	mintedId: string,
): CreateRefused | CreateCommitted | CreateUnknown | undefined {
	const message = err.msg ?? err.message;
	const record = recordOf(err.data);
	if (record === undefined) return undefined;
	const reason = isDocumentCreateReason(record.reason) ? record.reason : null;
	const stage = stringOf(record.stage) ?? null;
	const completed = isStringArray(record.completed) ? record.completed : [];
	switch (record.commitState) {
		case "none":
			if (reason === null || stage === null) return undefined;
			return {
				kind: "create-refused",
				reason,
				stage,
				message,
			};
		case "committed": {
			const id = stringOf(record.id);
			return {
				kind: "create-committed",
				docId: id !== undefined && id !== "" ? id : mintedId,
				reason,
				stage,
				completed,
				message,
			};
		}
		case "unknown":
			return {
				kind: "create-unknown",
				mintedId,
				message,
				reason,
				stage,
				completed,
			};
		default:
			return undefined;
	}
}

type GuardedCreate =
	| { kind: "guarded"; docId: string; content: string; hpath: string }
	| DocumentMismatch;

/** Shape-guard the 200 success payload; malformed or mismatched is
 * post-commit `DocumentMismatch`, never a raw `TypeError`. */
function guardCreatedDocument(
	payload: unknown,
	mintedId: string,
): GuardedCreate {
	const data = recordOf(payload);
	const document = recordOf(data?.document);
	const documentId = stringOf(document?.id);
	const dataId = stringOf(data?.id);
	const title = recordOf(document?.title);
	const content = stringOf(title?.text);
	const hpath = stringOf(document?.displayPath);
	const idMismatch = (
		field: "document.id" | "data.id",
		actualId: string | null,
	): DocumentMismatch => ({
		kind: "document-mismatch",
		field,
		docId: mintedId,
		actualId,
	});
	const malformedMismatch = (
		field: "title.text" | "displayPath",
	): DocumentMismatch => ({
		kind: "document-mismatch",
		field,
		docId: mintedId,
	});
	if (documentId !== mintedId)
		return idMismatch("document.id", documentId ?? null);
	if (dataId !== mintedId) return idMismatch("data.id", dataId ?? null);
	if (content === undefined) return malformedMismatch("title.text");
	if (hpath === undefined) return malformedMismatch("displayPath");
	return { kind: "guarded", docId: documentId, content, hpath };
}

/** The guarded-create core: trimmed-empty preflight → ID mint →
 * ID-addressed create → structured-classifier or shape guard → blocks-index
 * visibility poll. */
export async function createDocVerified(
	client: CreateKernelClient,
	probe: KernelProbeResult,
	input: {
		boxId: string;
		title: string;
		body: string;
		parentId?: string | undefined;
	},
): Promise<CreateDocOutcome> {
	const drift = refuseDrift(probe);
	if (drift !== undefined) return drift;
	// Trimmed-empty is primitives policy; non-empty titles go verbatim.
	if (input.title.trim() === "") return { kind: "mint-title" };
	const mintedId = newDocId();
	let payload: unknown;
	try {
		payload = await client.createDocByParent({
			notebook: input.boxId,
			parentID: input.parentId ?? null,
			id: mintedId,
			title: { format: "plain", text: input.title },
			markdown: input.body,
		});
	} catch (err) {
		const failure = catchMutation(err);
		if (failure.kind === "transport-unverified") {
			return { ...failure, mintedId };
		}
		if (failure.kind === "kernel-refused" && err instanceof SiYuanApiError) {
			const classified = createFailureOutcome(err, mintedId);
			if (classified !== undefined) return classified;
		}
		return failure;
	}
	const guarded = guardCreatedDocument(payload, mintedId);
	if (guarded.kind === "document-mismatch") return guarded;
	const { docId, content, hpath } = guarded;
	try {
		const row = await verifyWithinWindow(() =>
			rootEcho(client, input.boxId, docId),
		);
		if (row === undefined) {
			return { kind: "index-unconfirmed", docId, content, hpath };
		}
		return { kind: "created", docId, content, hpath };
	} catch (err) {
		return { ...catchVerification(err), docId };
	}
}
