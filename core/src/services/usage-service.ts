/**
 * Usage metering - recording seconds per billing period.
 *
 * A usage period row is (userId, periodStart, periodEnd, secondsUsed):
 *  - DEMO: one lifetime row (periodEnd null) - the 15 min credit never resets.
 *  - PRO: rows anchored to the Polar billing anniversary; order.paid /
 *    subscription webhooks advance currentPeriodStart, which rolls usage onto a
 *    fresh row automatically on next write.
 *  - SELF_HOST: never metered, no rows.
 *
 * Pro top-ups: User.topUpSeconds is bought time that never resets. It is spent
 * only once the period's allowance is used up: every second credited past the
 * plan limit comes off the balance.
 *
 * Seconds are credited by advancing RecordingSession.lastMeteredAt: the client
 * heartbeats while recording, and a server sweep rotates through ACTIVE
 * sessions in batches so a crashed tab still counts what actually ran and the cap
 * is enforced even with no client alive.
 */

import { type Prisma, prisma } from "../db/index.ts";
import {
	type Entitlements,
	getEntitlements,
	readEntitlements,
} from "./entitlements-service.ts";
import {
	stopRecordingSession,
	stopScreenRecordingSession,
} from "./recording-service.ts";
import { nextRecordingPage } from "./recording-sweep-service.ts";

/** DEMO's lifetime credit lives on a single fixed-anchor row. */
const LIFETIME_PERIOD_START = new Date(0);

export interface UsageSnapshot {
	plan: Entitlements["plan"];
	used: number;
	limit: number | null;
	remaining: number | null;
	/** Purchased top-up time still available (Pro only), in seconds. */
	topUp: number;
	resetsAt: Date | null;
	exhausted: boolean;
}

function currentPeriodBounds(
	entitlements: Entitlements,
	billing: { currentPeriodStart: Date | null; currentPeriodEnd: Date | null },
): { periodStart: Date; periodEnd: Date | null } {
	if (entitlements.plan === "pro" && billing.currentPeriodStart) {
		return {
			periodStart: billing.currentPeriodStart,
			periodEnd: billing.currentPeriodEnd,
		};
	}

	if (entitlements.plan === "pro") {
		// PRO without Polar period data (shouldn't happen - webhooks set it).
		// Fall back to calendar months so the cap still applies.
		const now = new Date();
		return {
			periodStart: new Date(
				Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
			),
			periodEnd: new Date(
				Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
			),
		};
	}

	return { periodStart: LIFETIME_PERIOD_START, periodEnd: null };
}

async function getOrCreateCurrentPeriod(
	userId: string,
	entitlements: Entitlements,
	db: Prisma.TransactionClient = prisma,
) {
	const billing = await db.user.findUniqueOrThrow({
		where: { id: userId },
		select: {
			currentPeriodStart: true,
			currentPeriodEnd: true,
			topUpSeconds: true,
		},
	});

	const { periodStart, periodEnd } = currentPeriodBounds(entitlements, billing);

	const where = { userId_periodStart: { userId, periodStart } };
	let period = await db.usagePeriod.findUnique({ where });
	if (!period) {
		await db.usagePeriod.createMany({
			data: { userId, periodStart, periodEnd, secondsUsed: 0 },
			skipDuplicates: true,
		});
		period = await db.usagePeriod.findUniqueOrThrow({ where });
	}
	// Top-ups only extend Pro.
	const topUp = entitlements.plan === "pro" ? billing.topUpSeconds : 0;
	return { ...period, topUp };
}

/**
 * Add metered seconds to a period, then take whatever landed past the plan
 * limit off the user's top-up balance. Returns the new snapshot.
 */
async function creditSeconds(
	tx: Prisma.TransactionClient,
	userId: string,
	entitlements: Entitlements,
	periodId: string,
	seconds: number,
): Promise<UsageSnapshot> {
	const updated = await tx.usagePeriod.update({
		where: { id: periodId },
		data: { secondsUsed: { increment: seconds } },
	});

	const limit = entitlements.recordingSecondsLimit;
	let topUp = 0;
	if (entitlements.plan === "pro" && limit !== null) {
		const overBefore = Math.max(0, updated.secondsUsed - seconds - limit);
		const overAfter = Math.max(0, updated.secondsUsed - limit);
		const spend = overAfter - overBefore;
		if (spend > 0) {
			await tx.$executeRaw`UPDATE "User" SET "topUpSeconds" = GREATEST(0, "topUpSeconds" - ${spend}) WHERE "id" = ${userId}`;
		}
		const user = await tx.user.findUnique({
			where: { id: userId },
			select: { topUpSeconds: true },
		});
		topUp = user?.topUpSeconds ?? 0;
	}

	return toSnapshot(entitlements, updated.secondsUsed, topUp);
}

type MeterClaim = {
	where: Prisma.RecordingSessionWhereUniqueInput;
	seconds: number;
	lastMeteredAt?: Date;
};

async function claimAndCredit(
	userId: string,
	selfHosted: boolean | null,
	claim: MeterClaim | null,
) {
	return prisma.$transaction(async (tx) => {
		// Serialize period creation and top-up spending with other sessions and renewals.
		await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
		const entitlements = await readEntitlements(tx, userId, selfHosted);
		if (!entitlements.metered) return null;

		const period = await getOrCreateCurrentPeriod(userId, entitlements, tx);
		if (claim) {
			const claimed = await tx.recordingSession.updateMany({
				where: claim.where,
				data: {
					lastMeteredAt: claim.lastMeteredAt,
					meteredSeconds: { increment: claim.seconds },
				},
			});
			if (claimed.count) {
				const usage = await creditSeconds(
					tx,
					userId,
					entitlements,
					period.id,
					claim.seconds,
				);
				return { usage, claimed: true };
			}
		}
		return {
			usage: toSnapshot(entitlements, period.secondsUsed, period.topUp),
			claimed: false,
		};
	});
}

function toSnapshot(
	entitlements: Entitlements,
	secondsUsed: number,
	topUp = 0,
): UsageSnapshot {
	const limit = entitlements.recordingSecondsLimit;
	// Past the allowance, secondsUsed has already been taken off topUp.
	const remaining =
		limit === null ? null : Math.max(0, limit - secondsUsed) + topUp;

	return {
		plan: entitlements.plan,
		used: secondsUsed,
		limit,
		remaining,
		topUp,
		resetsAt: entitlements.resetsAt,
		exhausted: remaining !== null && remaining <= 0,
	};
}

export async function getUsage(userId: string): Promise<UsageSnapshot> {
	const entitlements = await getEntitlements(userId);

	if (!entitlements.metered) {
		return toSnapshot(entitlements, 0);
	}

	const period = await getOrCreateCurrentPeriod(userId, entitlements);
	return toSnapshot(entitlements, period.secondsUsed, period.topUp);
}

/** The user whose credit a recording session burns (space host or owner). */
export async function resolveSessionOwner(session: {
	spaceId: string | null;
	userId: string | null;
}): Promise<string | null> {
	if (session.spaceId) {
		const space = await prisma.space.findUnique({
			where: { id: session.spaceId },
			select: { hostId: true },
		});
		return space?.hostId ?? null;
	}

	return session.userId;
}

/**
 * Gate for starting a recording: throws USAGE_EXHAUSTED when the owner's
 * metered credit is spent. Returns the owner's entitlements for further gating
 * (cloud backup, etc.).
 */
export async function assertCanRecord(
	ownerUserId: string,
	selfHosted?: boolean | null,
): Promise<Entitlements> {
	const entitlements = await getEntitlements(ownerUserId, selfHosted);
	// A space may have been created before its owner's Pro subscription ended.
	if (entitlements.plan === "selfhost" && !entitlements.selfHostAllowed) {
		throw new Error("SELFHOST_LICENSE_REQUIRED");
	}
	if (!entitlements.metered) return entitlements;

	// Judged by the side this recording runs on - getUsage() follows the
	// owner's CURRENT switch, which would let a platform session start
	// unmetered while self-host happens to be on.
	const period = await getOrCreateCurrentPeriod(ownerUserId, entitlements);
	const usage = toSnapshot(entitlements, period.secondsUsed, period.topUp);
	if (usage.exhausted) {
		throw new Error("USAGE_EXHAUSTED");
	}

	return entitlements;
}

type MeterableSession = {
	id: string;
	source: "SPACE" | "SCREEN_RECORDER";
	spaceId: string | null;
	userId: string | null;
	status: string;
	startedAt: Date;
	lastMeteredAt: Date | null;
	pausedAt: Date | null;
	selfHosted: boolean | null;
};

const METER_SESSION_SELECT = {
	id: true,
	source: true,
	spaceId: true,
	userId: true,
	status: true,
	startedAt: true,
	lastMeteredAt: true,
	pausedAt: true,
	selfHosted: true,
} as const;

/**
 * Credit the elapsed recording time since the last meter tick to the owner's
 * current usage period. Returns the owner's usage snapshot (null when the
 * session isn't metered - self-host or unresolvable owner).
 */
async function meterSession(
	session: MeterableSession,
	now: Date = new Date(),
): Promise<UsageSnapshot | null> {
	// Owner + space liveness in one lookup. A SPACE session whose space is no
	// longer LIVE is an orphan (its end path failed to stop it) - never credit
	// its wall-clock time; the sweep stops it.
	let ownerUserId: string | null;
	let creditable = true;
	if (session.spaceId) {
		const space = await prisma.space.findUnique({
			where: { id: session.spaceId },
			select: { hostId: true, status: true },
		});
		ownerUserId = space?.hostId ?? null;
		creditable = space?.status === "LIVE";
	} else {
		ownerUserId = session.userId;
	}
	if (!ownerUserId) return null;

	const from = session.lastMeteredAt ?? session.startedAt;
	const deltaSeconds = Math.floor((now.getTime() - from.getTime()) / 1000);

	const canClaim =
		deltaSeconds > 0 &&
		session.status === "ACTIVE" &&
		creditable &&
		!session.pausedAt;
	const result = await claimAndCredit(
		ownerUserId,
		session.selfHosted,
		canClaim
			? {
					where: {
						id: session.id,
						status: "ACTIVE",
						pausedAt: null,
						lastMeteredAt: session.lastMeteredAt,
					},
					// Advance by whole seconds so sub-second remainders carry forward.
					lastMeteredAt: new Date(from.getTime() + deltaSeconds * 1000),
					seconds: deltaSeconds,
				}
			: null,
	);
	return result?.usage ?? null;
}

export async function meterSessionById(
	sessionId: string,
): Promise<UsageSnapshot | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: METER_SESSION_SELECT,
	});

	if (!session) return null;
	return meterSession(session as MeterableSession);
}

/**
 * Pause a screen take's meter: credit everything up to now, then stop the
 * clock until resume.
 */
export async function pauseSessionMetering(sessionId: string): Promise<void> {
	await meterSessionById(sessionId);
	await prisma.recordingSession.updateMany({
		where: { id: sessionId, status: "ACTIVE", pausedAt: null },
		data: { pausedAt: new Date() },
	});
}

/**
 * Restart a paused take's meter. lastMeteredAt moves forward by the length of
 * the pause, so the paused stretch is never credited while the sub-second
 * remainder from before it still is.
 */
export async function resumeSessionMetering(sessionId: string): Promise<void> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { pausedAt: true, lastMeteredAt: true, startedAt: true },
	});
	if (!session?.pausedAt) return;
	const pausedMs = Math.max(0, Date.now() - session.pausedAt.getTime());
	const meteredTo = session.lastMeteredAt ?? session.startedAt;
	await prisma.recordingSession.updateMany({
		where: { id: sessionId, pausedAt: session.pausedAt },
		data: {
			pausedAt: null,
			lastMeteredAt: new Date(meteredTo.getTime() + pausedMs),
		},
	});
}

/** Recorded footage beyond this much over the metered time is billed. */
const RECONCILE_SLACK_SECONDS = 30;

/**
 * Bill a finished screen take for footage the meter didn't count. Pausing
 * stops the meter on the client's word, so the final video's real length is
 * the check: a take can't record more than it was charged for. Idempotent - a
 * re-finalize only bills what's still missing.
 */
export async function reconcileRecordedSeconds(
	sessionId: string,
	recordedSeconds: number,
): Promise<void> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: { userId: true, selfHosted: true, meteredSeconds: true },
	});
	if (!session?.userId) return;

	const missing = Math.floor(recordedSeconds) - session.meteredSeconds;
	if (missing <= RECONCILE_SLACK_SECONDS) return;

	const result = await claimAndCredit(session.userId, session.selfHosted, {
		where: { id: sessionId, meteredSeconds: session.meteredSeconds },
		seconds: missing,
	});
	if (!result?.claimed) return;
	console.warn(
		`[Usage] ${sessionId}: billed ${missing}s of recorded footage the meter missed`,
	);
}

/**
 * Stop a session whose owner's credit hit 0 - the recording is stopped but
 * everything captured so far is SAVED (chunks are already uploaded; stop kicks
 * off normal finalization). The client sees `exhausted` on its next heartbeat
 * and shows the upgrade CTA.
 */
async function stopExhaustedSession(session: MeterableSession): Promise<void> {
	console.warn(
		`[Usage] credit exhausted - stopping session ${session.id} (captured audio/video is kept)`,
	);

	if (session.source === "SCREEN_RECORDER" && session.userId) {
		await stopScreenRecordingSession(session.id, session.userId).catch(
			(error) =>
				console.error(
					`[Usage] failed to stop screen session ${session.id}:`,
					error,
				),
		);
		return;
	}

	await stopRecordingSession(session.id).catch((error) =>
		console.error(`[Usage] failed to stop session ${session.id}:`, error),
	);
}

/**
 * Server-side metering sweep: credit every ACTIVE session's elapsed time and
 * force-stop the ones whose owner ran out of credit. Runs on an interval so
 * crashed tabs still count and the cap holds with no client alive.
 */
export async function sweepActiveRecordingUsage(): Promise<void> {
	const page = await nextRecordingPage(
		"active-usage",
		{ status: "ACTIVE" },
		200,
	);
	if (!page.length) return;
	const sessions = await prisma.recordingSession.findMany({
		where: { status: "ACTIVE", id: { in: page.map(({ id }) => id) } },
		select: { ...METER_SESSION_SELECT, space: { select: { status: true } } },
	});

	for (const session of sessions) {
		try {
			// Leak guard: a SPACE session still ACTIVE after its space ended was
			// orphaned by a failed/missed end path. Stop it instead of metering -
			// otherwise it burns the owner's credit at wall-clock rate forever.
			if (session.spaceId && session.space?.status !== "LIVE") {
				console.warn(
					`[Usage] session ${session.id} still ACTIVE but its space is ${session.space?.status ?? "gone"} - stopping orphaned session`,
				);
				await stopRecordingSession(session.id).catch((error) =>
					console.error(
						`[Usage] failed to stop orphaned session ${session.id}:`,
						error,
					),
				);
				continue;
			}

			const usage = await meterSession(session as MeterableSession);
			if (usage?.exhausted) {
				await stopExhaustedSession(session as MeterableSession);
			}
		} catch (error) {
			console.error(`[Usage] metering sweep failed for ${session.id}:`, error);
		}
	}
}

/**
 * Heartbeat entry point: meter, and enforce the cap immediately (stop + save)
 * when credit hits zero mid-recording.
 */
export async function heartbeatSession(
	sessionId: string,
): Promise<UsageSnapshot | null> {
	const session = await prisma.recordingSession.findUnique({
		where: { id: sessionId },
		select: METER_SESSION_SELECT,
	});

	if (!session) return null;

	// Liveness for the abandoned-session sweep: a paused take sends no chunks
	// but keeps heartbeating.
	if (session.status === "ACTIVE") {
		await prisma.recordingSession.update({
			where: { id: sessionId },
			data: { lastHeartbeatAt: new Date() },
		});
	}

	const usage = await meterSession(session as MeterableSession);
	if (usage?.exhausted && session.status === "ACTIVE") {
		await stopExhaustedSession(session as MeterableSession);
	}

	return usage;
}
