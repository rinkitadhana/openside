import { randomUUID } from "node:crypto";
import {
	type EgressInfo,
	EgressStatus,
	EncodingOptionsPreset,
	StreamOutput,
	StreamProtocol,
} from "livekit-server-sdk";
import {
	type LivestreamDestination,
	type LivestreamStatus,
	type SpaceLivestream,
	type SpaceStatus,
	prisma,
} from "../db/index.ts";
import { getEgressClient } from "./egress-service.ts";
import { getEntitlements } from "./entitlements-service.ts";
import { resolveLiveKitForSpace } from "./infra-service.ts";

const INGEST: Record<LivestreamDestination, string> = {
	youtube: "rtmps://a.rtmps.youtube.com/live2/",
	twitch: "rtmps://ingest.global-contribute.live-video.net/app/",
};
const ACTIVE = ["starting", "live", "reconnecting", "stopping"] as const;
const START_WINDOW_MS = 45_000;
const RETRY_WINDOW_MS = 15_000;
const STOP_RETRY_MS = 10_000;

type Space = {
	id: string;
	status: SpaceStatus;
	livekitRoomName: string | null;
	expiresAt: Date | null;
};

const spaceFields = {
	id: true,
	status: true,
	livekitRoomName: true,
	expiresAt: true,
} as const;

type StreamSummary = {
	destination: LivestreamDestination | null;
	status: LivestreamStatus | "idle" | "unavailable";
};

export class LivestreamError extends Error {
	constructor(
		readonly statusCode: number,
		message: string,
	) {
		super(message);
	}
}

function summarize(
	stream?: Pick<SpaceLivestream, "destination" | "status"> | null,
	status?: StreamSummary["status"],
): StreamSummary {
	return {
		destination: stream?.destination ?? null,
		status: status ?? stream?.status ?? "idle",
	};
}

function isOpen(space: Space) {
	return (
		space.status === "LIVE" &&
		!!space.livekitRoomName &&
		(!space.expiresAt || space.expiresAt.getTime() > Date.now())
	);
}

function isActive(status: LivestreamStatus) {
	return ACTIVE.some((active) => active === status);
}

async function clientFor(spaceId: string) {
	return getEgressClient(await resolveLiveKitForSpace(spaceId), 8);
}

async function ownedSpace(spaceId: string, userId: string) {
	const space = await prisma.space.findUnique({
		where: { id: spaceId },
		select: { ...spaceFields, hostId: true, livestream: true },
	});
	if (!space) throw new LivestreamError(404, "Space not found.");
	if (space.hostId !== userId) {
		throw new LivestreamError(403, "Only the host can manage livestreaming.");
	}
	return space;
}

function rpcCode(error: unknown): unknown {
	return error && typeof error === "object" && "code" in error
		? error.code
		: undefined;
}

function requestUrls(info: EgressInfo): string[] {
	if (info.request.case !== "roomComposite") return [];
	const request = info.request.value;
	if (request.output.case === "stream") return request.output.value.urls;
	return request.streamOutputs.flatMap((output) => output.urls);
}

/** Only examine destination status; the SDK response also contains the private key. */
export function streamStatus(
	info: EgressInfo,
	destination: LivestreamDestination,
	now = Date.now(),
): LivestreamStatus {
	switch (info.status) {
		case EgressStatus.EGRESS_ENDING:
			return "stopping";
		case EgressStatus.EGRESS_COMPLETE:
			return "stopped";
		case EgressStatus.EGRESS_ABORTED:
		case EgressStatus.EGRESS_FAILED:
		case EgressStatus.EGRESS_LIMIT_REACHED:
			return "failed";
		case EgressStatus.EGRESS_ACTIVE: {
			const output =
				info.streamResults.find((stream) =>
					stream.url.startsWith(INGEST[destination]),
				) ??
				(info.streamResults.length === 1 ? info.streamResults[0] : undefined);
			if (!output) return "starting";
			// LiveKit StreamInfo.Status (ACTIVE=0, FINISHED=1, FAILED=2).
			// Keep the room reserved until LiveKit closes the egress itself.
			if (Number(output.status) !== 0) return "reconnecting";
			const lastRetryMs = Number(output.lastRetryAt / 1_000_000n);
			return lastRetryMs > now - RETRY_WINDOW_MS ? "reconnecting" : "live";
		}
		default:
			return "starting";
	}
}

async function transition(
	row: SpaceLivestream,
	status: LivestreamStatus,
	egressId = row.egressId,
): Promise<StreamSummary> {
	if (status === row.status && egressId === row.egressId) return summarize(row);
	const updated = await prisma.spaceLivestream.updateMany({
		where: {
			spaceId: row.spaceId,
			attemptId: row.attemptId,
			status: row.status,
			egressId: row.egressId,
		},
		data: { status, egressId },
	});
	if (updated.count) return summarize({ ...row, status });
	return summarize(
		await prisma.spaceLivestream.findUnique({
			where: { spaceId: row.spaceId },
		}),
	);
}

async function issueStop(
	client: Awaited<ReturnType<typeof clientFor>>,
	row: SpaceLivestream,
	egressId: string,
) {
	try {
		const info = await client.stopEgress(egressId);
		const status = streamStatus(info, row.destination);
		return transition(row, isActive(status) ? "stopping" : status, egressId);
	} catch (error) {
		if (rpcCode(error) === "not_found")
			return transition(row, "stopped", egressId);
		// A timeout can mean the stop reached LiveKit. Keep the reservation and poll.
		return summarize(row, "unavailable");
	}
}

async function refresh(
	space: Space,
	row: SpaceLivestream,
): Promise<StreamSummary> {
	if (!isActive(row.status)) return summarize(row);
	const roomName = space.livekitRoomName;
	if (!roomName) return transition(row, "stopped");
	const stopping = row.status === "stopping" || !isOpen(space);
	const pending = Date.now() - row.requestedAt.getTime() < START_WINDOW_MS;
	if (!row.egressId && pending)
		return summarize(row, stopping ? "stopping" : row.status);

	let client: Awaited<ReturnType<typeof clientFor>>;
	let results: EgressInfo[];
	try {
		client = await clientFor(space.id);
		results = await client.listEgress(
			row.egressId ? { egressId: row.egressId } : { roomName, active: true },
		);
	} catch (error) {
		return rpcCode(error) === "not_found"
			? transition(row, stopping ? "stopped" : "failed")
			: summarize(row, "unavailable");
	}

	// A start response can be lost. Reattach only to a single room-composite
	// egress for the expected destination created during this attempt.
	const matches = results.filter((info) =>
		row.egressId
			? info.egressId === row.egressId
			: info.roomName === roomName &&
				((info.status === EgressStatus.EGRESS_STARTING &&
					info.startedAt === 0n) ||
					Number(info.startedAt / 1_000_000n) >=
						row.requestedAt.getTime() - 2_000) &&
				requestUrls(info).some((url) =>
					url.startsWith(INGEST[row.destination]),
				),
	);
	if (matches.length > 1) return summarize(row, "unavailable");
	const info = matches[0];
	if (!info) {
		return pending
			? summarize(row)
			: transition(row, stopping ? "stopped" : "failed");
	}
	const status = streamStatus(info, row.destination);
	if (stopping && isActive(status)) {
		if (status === "stopping")
			return transition(row, "stopping", info.egressId);
		if (
			row.status === "stopping" &&
			Date.now() - row.updatedAt.getTime() < STOP_RETRY_MS
		) {
			return summarize(row);
		}
		// Claim this stop attempt before sending it so parallel polls don't retry it.
		const claimed = await prisma.spaceLivestream.updateMany({
			where: {
				spaceId: row.spaceId,
				attemptId: row.attemptId,
				updatedAt: row.updatedAt,
			},
			data: { status: "stopping", egressId: info.egressId },
		});
		if (!claimed.count) return summarize(row, "stopping");
		const claimedRow: SpaceLivestream = {
			...row,
			status: "stopping",
			egressId: info.egressId,
		};
		return issueStop(client, claimedRow, info.egressId);
	}
	return transition(row, status, info.egressId);
}

export async function getLivestream(spaceId: string, userId: string) {
	const space = await ownedSpace(spaceId, userId);
	return space.livestream
		? refresh(space, space.livestream)
		: summarize(null, isOpen(space) ? "idle" : "unavailable");
}

export async function startLivestream(
	spaceId: string,
	userId: string,
	input: { destination?: unknown; streamKey?: unknown } | null | undefined,
): Promise<StreamSummary> {
	const space = await ownedSpace(spaceId, userId);
	if (!isOpen(space)) throw new LivestreamError(409, "The space is not live.");
	const destination = input?.destination;
	const streamKey =
		typeof input?.streamKey === "string" ? input.streamKey.trim() : "";
	if (destination !== "youtube" && destination !== "twitch") {
		throw new LivestreamError(400, "Choose YouTube or Twitch.");
	}
	if (!/^[a-zA-Z0-9_-]{8,256}$/.test(streamKey)) {
		throw new LivestreamError(
			400,
			"Enter a valid stream key from your destination.",
		);
	}
	if (space.livestream && isActive(space.livestream.status)) {
		return refresh(space, space.livestream);
	}

	if (!(await getEntitlements(userId)).livestream) {
		throw new LivestreamError(
			403,
			"Starting a livestream requires Pro or Self-host.",
		);
	}

	let client: Awaited<ReturnType<typeof clientFor>>;
	try {
		client = await clientFor(spaceId);
	} catch {
		throw new LivestreamError(
			503,
			"Livestreaming is unavailable for this space.",
		);
	}

	const reserved = await prisma.$transaction(async (tx) => {
		await tx.$queryRaw`SELECT "id" FROM "Space" WHERE "id" = ${spaceId} FOR UPDATE`;
		const current = await tx.space.findUnique({
			where: { id: spaceId },
			select: { ...spaceFields, hostId: true, livestream: true },
		});
		if (!current || current.hostId !== userId || !isOpen(current)) {
			throw new LivestreamError(409, "The space is not live.");
		}
		if (current.livestream && isActive(current.livestream.status)) {
			return { row: current.livestream, roomName: null };
		}
		const record = {
			attemptId: randomUUID(),
			destination,
			status: "starting",
			requestedAt: new Date(),
			egressId: null,
		} as const;
		const row = await tx.spaceLivestream.upsert({
			where: { spaceId },
			create: { spaceId, ...record },
			update: record,
		});
		return { row, roomName: current.livekitRoomName };
	});
	const { row, roomName } = reserved;
	if (!roomName) return summarize(row);

	let info: EgressInfo;
	try {
		info = await client.startRoomCompositeEgress(
			roomName,
			new StreamOutput({
				protocol: StreamProtocol.RTMP,
				urls: [INGEST[destination] + streamKey],
			}),
			{ layout: "grid", encodingOptions: EncodingOptionsPreset.H264_720P_30 },
		);
	} catch (error) {
		// Never log the RPC error. LiveKit can include RTMP URLs in its diagnostics.
		if (
			[
				"invalid_argument",
				"not_found",
				"permission_denied",
				"unauthenticated",
				"failed_precondition",
			].includes(String(rpcCode(error)))
		) {
			return transition(row, "failed");
		}
		return summarize(row, "unavailable");
	}
	if (!info.egressId) return summarize(row, "unavailable");

	// Attach the accepted egress before resolving a potentially concurrent stop.
	// A stop after this transaction can always address the same egress ID.
	const current = await prisma.$transaction(async (tx) => {
		await tx.spaceLivestream.updateMany({
			where: { spaceId, attemptId: row.attemptId, egressId: null },
			data: { egressId: info.egressId },
		});
		return tx.space.findUnique({
			where: { id: spaceId },
			select: { ...spaceFields, livestream: true },
		});
	});
	if (!current?.livestream || current.livestream.attemptId !== row.attemptId) {
		await client.stopEgress(info.egressId).catch(() => undefined);
		return summarize(null, "unavailable");
	}
	if (current.livestream.status === "stopping" || !isOpen(current)) {
		return issueStop(client, current.livestream, info.egressId);
	}
	return transition(
		current.livestream,
		streamStatus(info, destination),
		info.egressId,
	);
}

async function stop(
	space: Space,
	row: SpaceLivestream,
): Promise<StreamSummary> {
	if (!isActive(row.status)) return summarize(row);
	if (row.status === "stopping") return refresh(space, row);
	const claimed = await prisma.spaceLivestream.updateMany({
		where: {
			spaceId: row.spaceId,
			attemptId: row.attemptId,
			status: { in: ["starting", "live", "reconnecting"] },
		},
		data: { status: "stopping" },
	});
	const current = await prisma.spaceLivestream.findUnique({
		where: { spaceId: space.id },
	});
	if (
		!claimed.count ||
		!current ||
		current.attemptId !== row.attemptId ||
		current.status !== "stopping"
	) {
		return summarize(current);
	}
	if (!current.egressId) return summarize(current);
	let client: Awaited<ReturnType<typeof clientFor>>;
	try {
		client = await clientFor(space.id);
	} catch {
		return summarize(current, "unavailable");
	}
	return issueStop(client, current, current.egressId);
}

export async function stopLivestream(spaceId: string, userId: string) {
	const space = await ownedSpace(spaceId, userId);
	return space.livestream ? stop(space, space.livestream) : summarize(null);
}

export async function stopSpaceLivestream(spaceId: string) {
	const space = await prisma.space.findUnique({
		where: { id: spaceId },
		select: { ...spaceFields, livestream: true },
	});
	if (space?.livestream) await stop(space, space.livestream);
}

export async function finishLivestream(info: EgressInfo) {
	if (!info.egressId) return;
	const row = await prisma.spaceLivestream.findUnique({
		where: { egressId: info.egressId },
	});
	if (!row || !isActive(row.status)) return;
	const next = streamStatus(info, row.destination);
	if (!isActive(next)) await transition(row, next);
}

export async function reconcileLivestreams() {
	const streams = await prisma.spaceLivestream.findMany({
		where: {
			status: { in: [...ACTIVE] },
			OR: [
				{ status: "stopping" },
				{
					egressId: null,
					requestedAt: { lte: new Date(Date.now() - START_WINDOW_MS) },
				},
				{ space: { status: { not: "LIVE" } } },
				{ space: { expiresAt: { lte: new Date() } } },
			],
		},
		include: { space: { select: spaceFields } },
	});
	await Promise.allSettled(
		streams.map(({ space, ...row }) => refresh(space, row)),
	);
}
