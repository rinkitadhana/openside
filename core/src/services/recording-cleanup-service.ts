import { type RecordingStorageCleanup, prisma } from "../db/index.ts";
import {
	type CleanupDestination,
	restoreCleanupDestination,
	snapshotCleanupDestinations,
} from "./infra-service.ts";
import {
	PUT_URL_TTL_SECONDS,
	deleteObjectsInBucket,
	deletePrefixTargets,
} from "./storage-service.ts";

const CLEANUP_LEASE_MS = 5 * 60_000;
const CLEANUP_RETRY_MS = 60_000;

type CleanupPlan = CleanupDestination & {
	prefixes: string[];
	keys: string[];
	verifyAfter: Date;
};

/** Resolve known keys and sweep prefixes before deleting the storage stamps. */
export async function planRecordingCleanup(
	prefixes: string[],
	keys: Set<string>,
): Promise<CleanupPlan[]> {
	const plans = new Map<string, CleanupPlan>();
	// Sweep again after previously issued upload URLs have expired.
	const verifyAfter = new Date(Date.now() + (PUT_URL_TTL_SECONDS + 60) * 1000);
	const getPlans = async (key: string) => {
		const destinations = await snapshotCleanupDestinations(key);
		return destinations.map((destination) => {
			const id = `${destination.accountId}/${destination.bucket}/${destination.accessKey ? "self" : "platform"}`;
			const existing = plans.get(id);
			if (existing) return existing;
			const plan = { ...destination, prefixes: [], keys: [], verifyAfter };
			plans.set(id, plan);
			return plan;
		});
	};

	const plansByPrefix = new Map<string, CleanupPlan[]>();
	for (const prefix of prefixes.toSorted((a, b) => b.length - a.length)) {
		const targets = await getPlans(prefix);
		plansByPrefix.set(prefix, targets);
		for (const plan of targets) plan.prefixes.push(prefix);
	}
	for (const key of keys) {
		const prefix = Array.from(plansByPrefix.keys()).find((value) =>
			key.startsWith(value),
		);
		const targets =
			(prefix && plansByPrefix.get(prefix)) || (await getPlans(key));
		for (const plan of targets) plan.keys.push(key);
	}
	return [...plans.values()];
}

async function processCleanup(job: RecordingStorageCleanup, now: Date) {
	const lease = new Date(Date.now() + CLEANUP_LEASE_MS);
	const claim = await prisma.recordingStorageCleanup.updateMany({
		where: { id: job.id, nextAttemptAt: job.nextAttemptAt },
		data: { nextAttemptAt: lease },
	});
	if (!claim.count) return;

	const claimed = { id: job.id, nextAttemptAt: lease };
	try {
		const destination = restoreCleanupDestination(job);
		await deleteObjectsInBucket(destination, job.keys);
		await deletePrefixTargets(
			job.prefixes.map((prefix) => ({ prefix, buckets: [destination] })),
		);
		if (job.verifyAfter <= now) {
			await prisma.recordingStorageCleanup.deleteMany({ where: claimed });
		} else {
			await prisma.recordingStorageCleanup.updateMany({
				where: claimed,
				data: { nextAttemptAt: job.verifyAfter },
			});
		}
	} catch {
		console.error(`[RecordingCleanup] job ${job.id} failed and will retry`);
		await prisma.recordingStorageCleanup.updateMany({
			where: claimed,
			data: { nextAttemptAt: new Date(Date.now() + CLEANUP_RETRY_MS) },
		});
	}
}

export async function retryRecordingCleanup(): Promise<void> {
	const now = new Date();
	const jobs = await prisma.recordingStorageCleanup.findMany({
		where: { nextAttemptAt: { lte: now } },
		orderBy: { nextAttemptAt: "asc" },
		take: 10,
	});
	await Promise.all(jobs.map((job) => processCleanup(job, now)));
}
