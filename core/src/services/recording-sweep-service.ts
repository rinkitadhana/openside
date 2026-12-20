import { type Prisma, prisma } from "../db/index.ts";

type RecordingSweep = "active-usage" | "meeting-finalize" | "screen-finalize";

export function nextRecordingPage(
	name: RecordingSweep,
	where: Prisma.RecordingSessionWhereInput,
	limit: number,
) {
	return prisma.$transaction(async (tx) => {
		// Lock only the cursor while allocating a page. Work runs after commit.
		const cursor = await tx.recordingSweepCursor.upsert({
			where: { name },
			create: { name },
			update: { name },
		});
		const page = (afterId: string | null, throughId: string | null) =>
			tx.recordingSession.findMany({
				where: {
					AND: [
						where,
						{ id: { gt: afterId ?? undefined, lte: throughId ?? undefined } },
					],
				},
				select: { id: true },
				orderBy: { id: "asc" },
				take: limit + 1,
			});

		let { throughId } = cursor;
		let rows = await page(cursor.afterId, throughId);
		if (!rows.length && cursor.afterId) {
			// The remaining sessions left the sweep between ticks.
			throughId = null;
			rows = await page(null, null);
		}
		if (rows.length > limit) {
			rows.pop();
			// Bound this pass so a continuous stream of new IDs cannot delay wraparound.
			throughId ??=
				(
					await tx.recordingSession.findFirst({
						orderBy: { id: "desc" },
						select: { id: true },
					})
				)?.id ?? null;
			await tx.recordingSweepCursor.update({
				where: { name },
				data: { afterId: rows.at(-1)?.id, throughId },
			});
		} else if (cursor.afterId) {
			await tx.recordingSweepCursor.update({
				where: { name },
				data: { afterId: null, throughId: null },
			});
		}
		return rows;
	});
}
