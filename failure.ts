// The shared pre-judgment failure taxonomy — one home for the four arms
// every verified mutation outcome union composes and for the error
// classification that renders them. Leaf module: imports only the layer-1
// error classes and the probe type, so every flow module can depend on it
// without a cycle.
//
// The class list is the contract: SiYuanAuthError and SiYuanRateLimitError
// are siblings of SiYuanApiError, never subclasses — the fact that makes
// the classification's instanceof branch safe. A new layer-1 error
// class lands here once instead of per flow site: it extends `KernelCause`,
// and every exhaustive consumer fails typecheck until it names the new
// arm. Every consumer of the classification routes through `causeOf`.

import {
	SiYuanApiError,
	SiYuanAuthError,
	SiYuanNetworkError,
	SiYuanRateLimitError,
	SiYuanTimeoutError,
} from "siyuan-kernel-api";
import type { KernelProbeResult } from "./version.js";

/** The four pre-judgment failure arms every verified mutation outcome
 * union carries — policy lives beside their producers (`refuseDrift`,
 * `mutationFailureOf`, `verificationFailureOf`). Composed by each union so
 * a new arm fails typecheck once in the consumer's failure-ladder mapper.
 * `transport-unverified` covers transport failures, kernel HTTP 5xx, and 2xx
 * without a usable success envelope — all outcome-unknown, never
 * blind-retried. */
export type MutationFailure =
	| { kind: "drift"; observed: string }
	| { kind: "transport-unverified"; detail: string }
	| {
			kind: "kernel-refused";
			message: string;
			reason?: string | undefined;
	  }
	| { kind: "verification-failed"; cause: KernelCause; detail: string };

/** The cause taxonomy over the layer-1 error classes — one arm per class,
 * closed so a new layer-1 error class fails every consumer's exhaustive
 * switch typecheck. Declared here beside `causeOf`. The read barrel
 * carries `KernelCause` + `causeOf` (the layer-1 identity surface's
 * classification half).
 *
 * `auth` carries the HTTP status and `rate-limit` the kernel's served
 * Retry-After so a consumer feeding its breaker/lock schedule and wording
 * never needs the caught instance — the class list stays here alone. The
 * verification-failed arm's `auth`/`rate-limit` legs are load-bearing (the
 * acked-mutation rationale lives on `verificationFailureOf`): the consumer
 * must both feed its breaker/lock schedule AND word "the write may already
 * be applied" — a raw rethrow would erase the second fact. The rate-limit
 * leg carries the kernel's served Retry-After: it is what a 429-cooldown
 * schedule plans around, and the rethrow it replaces preserved it verbatim
 * — the verdict must not downgrade it to prose. */
export type KernelCause =
	| { kind: "transport" }
	| { kind: "kernel" }
	| { kind: "auth"; status: number }
	| { kind: "rate-limit"; retryAfterSeconds?: number | undefined };

/** The drift arm on its own — the shape `refuseDrift` produces, composed
 * by the flows that cannot take the whole ladder. */
export type DriftFailure = Extract<MutationFailure, { kind: "drift" }>;

/** The transport-unverified arm on its own — outcome unknown. */
export type TransportUnverified = Extract<
	MutationFailure,
	{ kind: "transport-unverified" }
>;

/** The kernel-refused arm on its own — composed beside
 * `JudgedKernelRefusal` and `JudgedTransportFailure` by flows whose
 * refusal/transport arms carry their own evidence (the batched route's
 * judged set). On the batched route a refusal over HTTP is NOT proof of
 * non-application — the kernel can fail after the commit — so the consumer
 * verifies from a fresh read before wording this as "nothing landed". */
export type KernelRefusal = Extract<
	MutationFailure,
	{ kind: "kernel-refused" }
>;

/** `kernel-refused` with the caller's judged set attached — the batched
 * route's refusal shape. A refusal over HTTP is not proof of
 * non-application, so the whole judged set rides the arm and the consumer
 * verifies from a fresh read instead of re-deriving it. */
export type JudgedKernelRefusal = KernelRefusal & {
	judgedBlockIds: string[];
};

/** The mutation-phase arms on their own — the shape `catchMutation`
 * produces, composed by the flows that cannot take the whole ladder. */
export type MutationPhaseFailure = TransportUnverified | KernelRefusal;

/** The verification-failed arm on its own — the mutation acked but its
 * post-write judgment is missing. */
export type VerificationFailed = Extract<
	MutationFailure,
	{ kind: "verification-failed" }
>;

/** `transport-unverified` with the caller's judged set attached — the
 * batched-route shape. With no ack the commit-wait guarantee does not
 * apply, so the WHOLE judged set is what may be gone, and the verdict
 * carries it: the consumer never re-derives what a verdict observed.
 * Composed over the shared ladder arm, so a field added there fails
 * typecheck here instead of being silently dropped. */
export type JudgedTransportFailure = TransportUnverified & {
	judgedBlockIds: string[];
};

/** The post-write walk failure with the caller's judged set attached —
 * the batched route's other outcome-unknown shape: the mutation phase is
 * over (for the batched path, the batch HAS committed or rolled back per
 * the commit-wait fact) but a post-write walk threw — or the post-ack
 * landed judgment itself threw on an internal invariant — so the judgment
 * is missing. The judged set rides the arm — on a committed batch it is
 * wider than the issued ids (a delete takes the closure, a move the
 * run) — so the consumer never re-derives what the transport observed.
 * Composed by the batched sequences' unverified unions (`moveSection.ts`,
 * `sectionDeleteCore.ts`). */
export type JudgedWalkFailure = {
	kind: "walk-failed";
	error: unknown;
	judgedBlockIds: string[];
};

/** The kernel-coupled drift refusal, judged from the required probe —
 * `undefined` when the verdict is not drift. Every verified mutation
 * checks this before any kernel call. */
export function refuseDrift(
	probe: KernelProbeResult,
): DriftFailure | undefined {
	if (probe.verdict !== "drift") return undefined;
	return { kind: "drift", observed: probe.kernelVersion };
}

/** The layer-1 classification, one home: every thrown value maps to the
 * `KernelCause` arm naming its class, or `undefined` when it is not a
 * layer-1 error at all (the caller rethrows unchanged). The specific
 * classes are matched BEFORE the `SiYuanApiError` catch-all so the arms
 * survive even if layer 1 ever nests them under it. Consumers switch
 * exhaustively on `kind` and keep only their policy — the class list is
 * never re-encoded outside this module. */
export function causeOf(err: unknown): KernelCause | undefined {
	if (err instanceof SiYuanNetworkError || err instanceof SiYuanTimeoutError) {
		return { kind: "transport" };
	}
	if (err instanceof SiYuanAuthError) {
		return { kind: "auth", status: err.status };
	}
	if (err instanceof SiYuanRateLimitError) {
		return { kind: "rate-limit", retryAfterSeconds: err.retryAfterSeconds };
	}
	if (err instanceof SiYuanApiError) {
		return { kind: "kernel" };
	}
	return undefined;
}

function kernelRefusalReasonOf(err: unknown): string | undefined {
	if (!(err instanceof SiYuanApiError)) return undefined;
	const data = err.data;
	if (typeof data !== "object" || data === null) return undefined;
	const reason = (data as { reason?: unknown }).reason;
	return typeof reason === "string" ? reason : undefined;
}

/** Mutation-phase classification: transport failures, kernel HTTP 5xx
 * responses, and 2xx responses without a parseable envelope (or whose
 * guarded unwrap failed) are outcome-UNKNOWN (the mutation may already be
 * applied — never "unreachable"-shaped). The kernel's recovery middleware
 * answers any recovered panic on an `/api/` route with HTTP 500 `code:-1`,
 * which can occur after a write or transaction partially or fully landed;
 * layer-1 writes never retry 5xx. A 2xx body that is not a parseable success
 * envelope (or a success envelope whose guarded unwrap failed) has
 * `code === undefined`; the request reached the server and the write may have
 * committed, so it is unknown too. A synchronous enveloped kernel rejection
 * carries the kernel's message verbatim and its structured `reason` when the
 * envelope supplies one. `undefined` means the error is not a
 * flow-classifiable failure — the caller rethrows it unchanged for the
 * caller's gate (auth and rate-limit ride the breaker and 429-cooldown paths
 * there).
 *
 * The auth/rate-limit rethrow is safe HERE and only here: the kernel
 * checks auth in middleware before any handler runs, so a mutation-phase
 * auth error provably means the mutation never executed — "auth failed"
 * and "nothing applied" are the same statement. Verification-phase auth
 * errors do NOT get this treatment (see `verificationFailureOf`). */
function mutationFailureOf(err: unknown): MutationPhaseFailure | undefined {
	const cause = causeOf(err);
	if (cause === undefined) return undefined;
	const detail = err instanceof Error ? err.message : String(err);
	switch (cause.kind) {
		case "transport":
			return { kind: "transport-unverified", detail };
		case "kernel": {
			// Recovery 5xx and unusable 2xx are outcome-unknown.
			if (
				err instanceof SiYuanApiError &&
				(err.status >= 500 ||
					(err.status >= 200 && err.status < 300 && err.code === undefined))
			) {
				return { kind: "transport-unverified", detail };
			}
			const reason = kernelRefusalReasonOf(err);
			if (reason === undefined) {
				return { kind: "kernel-refused", message: detail };
			}
			return { kind: "kernel-refused", message: detail, reason };
		}
		case "auth":
		case "rate-limit":
			return undefined;
	}
	cause satisfies never;
	return undefined;
}

/** Verification-phase classification: every post-mutation read failure is
 * `verification-failed` — the mutation has already acked by the time a
 * verification read runs, so a 401/403 (token or role changed mid-flow)
 * or a 429 (the API-token bucket for this IP is locked and any API-token
 * call on this IP re-arms it) leaves the write APPLIED-BUT-UNJUDGED;
 * rethrowing would let the consumer read that state
 * as "nothing happened" and blind-retry after the lockout, duplicating
 * the write. `undefined` means rethrow.
 *
 * Every layer-1 error class classifies here, including auth and rate-limit
 * — the deliberate opposite of `mutationFailureOf`. The `cause` leg
 * preserves the class so the consumer still feeds its breaker/lock
 * schedule from the same verdict it renders the never-retry wording from. */
function verificationFailureOf(err: unknown): VerificationFailed | undefined {
	const cause = causeOf(err);
	if (cause === undefined) return undefined;
	return {
		kind: "verification-failed",
		cause,
		detail: err instanceof Error ? err.message : String(err),
	};
}

/** The mutation-phase catch body, one home: classify with
 * `mutationFailureOf`, rethrowing what it declines. Every flow's
 * mutation try/catch is this call. The two-argument form attaches the
 * caller's judged set to both outcome-unknown arms (the batched route:
 * the whole judged set is what may be gone or what the refusal must be
 * verified against). */
export function catchMutation(err: unknown): MutationPhaseFailure;
export function catchMutation(
	err: unknown,
	judgedBlockIds: string[],
): JudgedKernelRefusal | JudgedTransportFailure;
export function catchMutation(
	err: unknown,
	judgedBlockIds?: string[],
): MutationPhaseFailure | JudgedKernelRefusal | JudgedTransportFailure {
	const failure = mutationFailureOf(err);
	if (failure === undefined) throw err;
	if (judgedBlockIds === undefined) return failure;
	return { ...failure, judgedBlockIds };
}

/** The verification-phase catch body, one home: classify with
 * `verificationFailureOf`, rethrow only what is not a layer-1 error at
 * all. Every flow's verification try/catch is this call. */
export function catchVerification(err: unknown): VerificationFailed {
	const failure = verificationFailureOf(err);
	if (failure === undefined) throw err;
	return failure;
}
