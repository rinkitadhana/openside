import assert from "node:assert/strict";
import { test } from "node:test";
import { EgressInfo, EgressStatus } from "livekit-server-sdk";
import { streamStatus } from "./livestream-service.ts";

const now = 1_780_000_000_000;
const url = "rtmps://a.rtmps.youtube.com/live2/redacted";

test("a livestream goes live once its destination is receiving media", () => {
	const awaitingOutput = new EgressInfo({ status: EgressStatus.EGRESS_ACTIVE });
	assert.equal(streamStatus(awaitingOutput, "youtube", now), "starting");

	const healthy = EgressInfo.fromJson({
		status: "EGRESS_ACTIVE",
		streamResults: [{ url, status: "ACTIVE" }],
	});
	assert.equal(streamStatus(healthy, "youtube", now), "live");
});

test("retrying or failing destinations stay reserved until the egress finishes", () => {
	const retrying = EgressInfo.fromJson({
		status: "EGRESS_ACTIVE",
		streamResults: [
			{
				url,
				status: "ACTIVE",
				lastRetryAt: String(BigInt(now - 1000) * 1_000_000n),
			},
		],
	});
	assert.equal(streamStatus(retrying, "youtube", now), "reconnecting");
	assert.equal(streamStatus(retrying, "youtube", now + 20_000), "live");

	const failedDestination = EgressInfo.fromJson({
		status: "EGRESS_ACTIVE",
		streamResults: [{ url, status: "FAILED" }],
	});
	assert.equal(streamStatus(failedDestination, "youtube", now), "reconnecting");
	assert.equal(
		streamStatus(
			new EgressInfo({ status: EgressStatus.EGRESS_FAILED }),
			"youtube",
			now,
		),
		"failed",
	);
	assert.equal(
		streamStatus(
			new EgressInfo({ status: EgressStatus.EGRESS_COMPLETE }),
			"youtube",
			now,
		),
		"stopped",
	);
});
