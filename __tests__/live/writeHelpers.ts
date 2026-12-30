// Helpers shared by the live write-pin files — create.live.test.ts owns the
// guarded-create pins while writePins.live.test.ts keeps the title-guard,
// edit, and insert pins.
import { expect } from "vitest";
import type { SiYuanKernelClient } from "siyuan-kernel-api";
import type { KernelProbeResult } from "siyuan-kernel-primitives";
import {
	createDocVerified,
	type CreateDocOutcome,
} from "siyuan-kernel-primitives/write";

type CreatedOutcome = Extract<CreateDocOutcome, { kind: "created" }>;

/** Run a create, assert the created arm, and return its narrowed evidence. */
export async function expectCreated(
	client: SiYuanKernelClient,
	probe: KernelProbeResult,
	input: Parameters<typeof createDocVerified>[2],
): Promise<CreatedOutcome> {
	const outcome = await createDocVerified(client, probe, input);
	expect(outcome.kind).toBe("created");
	if (outcome.kind !== "created") {
		throw new Error(`expected created, got ${outcome.kind}`);
	}
	return outcome;
}
