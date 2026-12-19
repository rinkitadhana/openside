/**
 * Polar billing. Our DB is the source of truth, driven by webhooks:
 *
 *   subscription.created / .active   -> plan=pro, sync billing period
 *   subscription.updated             -> sync status/period/cancel flag
 *   subscription.canceled            -> keep pro until period end (flag only)
 *   subscription.revoked             -> downgrade immediately
 *   order.paid                       -> renewal: sync the new billing period,
 *                                       which rolls the usage window; or a
 *                                       one-time self-host license purchase
 *   order.refunded                   -> full refund of the self-host license
 *                                       revokes it and switches self-host off
 *   order.paid (top-up pack)         -> adds Pro top-up time; a refund takes
 *                                       back whatever of it is unspent
 *
 * Webhooks are verified (Standard Webhooks HMAC-SHA256) and idempotent -
 * deliveries dedupe on the webhook-id header via ProcessedWebhookEvent.
 *
 * Env: POLAR_ACCESS_TOKEN, POLAR_WEBHOOK_SECRET, POLAR_PRO_PRODUCT_ID,
 *      POLAR_SELFHOST_PRODUCT_ID, POLAR_TOPUP_{5H,10H,25H}_PRODUCT_ID,
 *      POLAR_SERVER ("sandbox" | "production", default sandbox).
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { type Prisma, prisma } from "../db/index.ts";
import { activeProFilter } from "./entitlements-service.ts";
import { invalidateInfraCache } from "./infra-service.ts";

function getPolarApiBase(): string {
	return process.env.POLAR_SERVER === "production"
		? "https://api.polar.sh"
		: "https://sandbox-api.polar.sh";
}

function getPolarAccessToken(): string {
	const token = process.env.POLAR_ACCESS_TOKEN;
	if (!token) throw new Error("POLAR_NOT_CONFIGURED");
	return token;
}

async function polarPost(
	path: string,
	body: unknown,
): Promise<Record<string, unknown>> {
	const res = await fetch(`${getPolarApiBase()}/v1${path}`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${getPolarAccessToken()}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) {
		throw new Error(
			`Polar POST ${path} failed (${res.status}): ${await res.text()}`,
		);
	}
	return (await res.json()) as Record<string, unknown>;
}

// Webhook signature verification (Standard Webhooks spec)

/**
 * Verify a Polar webhook delivery. Signed content is `${id}.${timestamp}.${body}`
 * with HMAC-SHA256 keyed by the base64 secret (after the optional whsec_ prefix).
 * The signature header holds space-separated `v1,<base64>` entries.
 */
export function verifyPolarWebhook(params: {
	rawBody: Buffer;
	headers: {
		id: string | undefined;
		timestamp: string | undefined;
		signature: string | undefined;
	};
}): boolean {
	const secretRaw = process.env.POLAR_WEBHOOK_SECRET;
	const { id, timestamp, signature } = params.headers;
	if (!secretRaw || !id || !timestamp || !signature) return false;

	// The timestamp header must be a valid number, but we don't reject on age:
	// retries and manual redeliveries reuse the original timestamp, so an
	// age-based cutoff would drop legitimate deliveries after a brief outage.
	// Replay is already prevented by the ProcessedWebhookEvent dedupe table.
	if (!Number.isFinite(Number(timestamp))) return false;

	const signedContent = `${id}.${timestamp}.${params.rawBody.toString("utf8")}`;

	// Polar signs with the endpoint's secret, but the key derivation depends on
	// how the endpoint was configured: the Standard Webhooks scheme base64-decodes
	// the secret after stripping the `whsec_` prefix, while a "Raw"-style secret is
	// used as the literal string. Accept a match under any derivation so either
	// configuration verifies.
	const stripped = secretRaw.startsWith("whsec_")
		? secretRaw.slice(6)
		: secretRaw;
	const keyCandidates = [
		Buffer.from(secretRaw, "utf8"), // raw secret string, prefix included
		Buffer.from(stripped, "base64"), // Standard Webhooks base64 secret
		Buffer.from(stripped, "utf8"), // raw secret string, prefix stripped
	];

	for (const entry of signature.split(" ")) {
		const [version, sig] = entry.split(",");
		if (version !== "v1" || !sig) continue;
		const candidate = Buffer.from(sig, "base64");
		for (const key of keyCandidates) {
			const expected = createHmac("sha256", key).update(signedContent).digest();
			if (
				candidate.length === expected.length &&
				timingSafeEqual(candidate, expected)
			) {
				return true;
			}
		}
	}

	return false;
}

// Webhook event handling

interface PolarSubscription {
	id: string;
	status: string;
	customer_id?: string;
	current_period_start?: string | null;
	current_period_end?: string | null;
	cancel_at_period_end?: boolean;
	metadata?: Record<string, unknown>;
	customer?: { id?: string; email?: string; external_id?: string | null };
}

const ACTIVE_SUBSCRIPTION_STATUSES = new Set(["active", "trialing"]);

/**
 * Resolve which of our users a Polar object belongs to. Preference order:
 * checkout metadata.userId -> customer external_id (we set it to user.id) ->
 * previously stored polarCustomerId -> customer email.
 */
async function resolveUserForSubscription(
	tx: Prisma.TransactionClient,
	sub: PolarSubscription,
) {
	const metadataUserId =
		typeof sub.metadata?.userId === "string" ? sub.metadata.userId : null;
	if (metadataUserId) {
		const user = await tx.user.findUnique({
			where: { id: metadataUserId },
		});
		if (user) return user;
	}

	const externalId = sub.customer?.external_id;
	if (externalId) {
		const user = await tx.user.findUnique({ where: { id: externalId } });
		if (user) return user;
	}

	const customerId = sub.customer_id ?? sub.customer?.id;
	if (customerId) {
		const user = await tx.user.findUnique({
			where: { polarCustomerId: customerId },
		});
		if (user) return user;
	}

	const email = sub.customer?.email;
	if (email) {
		const user = await tx.user.findUnique({ where: { email } });
		if (user) return user;
	}

	return null;
}

function subscriptionBillingFields(sub: PolarSubscription) {
	return {
		polarSubscriptionId: sub.id,
		polarCustomerId: sub.customer_id ?? sub.customer?.id ?? undefined,
		subscriptionStatus: sub.status,
		currentPeriodStart: sub.current_period_start
			? new Date(sub.current_period_start)
			: null,
		currentPeriodEnd: sub.current_period_end
			? new Date(sub.current_period_end)
			: null,
		cancelAtPeriodEnd: sub.cancel_at_period_end ?? false,
	};
}

async function applySubscription(
	tx: Prisma.TransactionClient,
	sub: PolarSubscription,
	eventType: string,
) {
	const user = await resolveUserForSubscription(tx, sub);
	if (!user) {
		console.error(
			`[Polar] ${eventType}: could not match subscription ${sub.id} to a user`,
		);
		return;
	}

	if (eventType === "subscription.revoked") {
		// Access ends NOW (refund/chargeback/failed payment past dunning).
		await tx.user.update({
			where: { id: user.id },
			data: {
				plan: "DEMO",
				subscriptionStatus: sub.status,
				cancelAtPeriodEnd: false,
			},
		});
		console.log(`[Polar] revoked - ${user.id} downgraded to DEMO`);
		return;
	}

	const isActive = ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status);
	// "canceled" keeps PRO until the paid period lapses - the entitlements layer
	// downgrades once currentPeriodEnd passes. Never flip plan early here.
	const keepsAccessUntilPeriodEnd =
		sub.cancel_at_period_end === true || sub.status === "canceled";

	await tx.user.update({
		where: { id: user.id },
		data: {
			...subscriptionBillingFields(sub),
			...(isActive || keepsAccessUntilPeriodEnd ? { plan: "PRO" } : {}),
		},
	});

	console.log(
		`[Polar] ${eventType} - user ${user.id} status=${sub.status} periodEnd=${sub.current_period_end}`,
	);
}

interface PolarOrder {
	id: string;
	status?: string;
	product_id?: string | null;
	product?: { id?: string } | null;
	items?: { product_id?: string | null }[];
	customer_id?: string;
	metadata?: Record<string, unknown>;
	customer?: { id?: string; email?: string; external_id?: string | null };
	subscription?: PolarSubscription | null;
}

function orderHasProduct(order: PolarOrder, productId: string | undefined) {
	if (!productId) return false;
	return (
		order.product_id === productId ||
		order.product?.id === productId ||
		!!order.items?.some((item) => item.product_id === productId)
	);
}

function isSelfHostOrder(order: PolarOrder): boolean {
	return orderHasProduct(order, process.env.POLAR_SELFHOST_PRODUCT_ID);
}

/** Pro top-up packs: hours of recording time added to the balance. */
export const TOP_UP_PACKS = {
	topup_5h: { hours: 5, env: "POLAR_TOPUP_5H_PRODUCT_ID" },
	topup_10h: { hours: 10, env: "POLAR_TOPUP_10H_PRODUCT_ID" },
	topup_25h: { hours: 25, env: "POLAR_TOPUP_25H_PRODUCT_ID" },
} as const;

export type TopUpPack = keyof typeof TOP_UP_PACKS;

function topUpSecondsForOrder(order: PolarOrder): number {
	for (const pack of Object.values(TOP_UP_PACKS)) {
		if (orderHasProduct(order, process.env[pack.env])) {
			return pack.hours * 3600;
		}
	}
	return 0;
}

async function grantTopUp(
	tx: Prisma.TransactionClient,
	order: PolarOrder,
	seconds: number,
) {
	const user = await resolveUserForSubscription(
		tx,
		order as unknown as PolarSubscription,
	);
	if (!user) {
		console.error(
			`[Polar] order.paid: could not match top-up order ${order.id} to a user`,
		);
		return;
	}
	const { count } = await tx.topUpOrder.createMany({
		data: { id: order.id, userId: user.id, seconds },
		skipDuplicates: true,
	});
	if (count === 0) return;
	await tx.user.update({
		where: { id: user.id },
		data: { topUpSeconds: { increment: seconds } },
	});
	console.log(`[Polar] top-up ${seconds}s granted to ${user.id}`);
}

async function revokeTopUp(tx: Prisma.TransactionClient, order: PolarOrder) {
	if (order.status !== "refunded") return;
	const topUp = await tx.topUpOrder.findUnique({ where: { id: order.id } });
	if (!topUp || topUp.refunded) return;
	await tx.topUpOrder.update({
		where: { id: order.id },
		data: { refunded: true },
	});
	await tx.$executeRaw`UPDATE "User" SET "topUpSeconds" = GREATEST(0, "topUpSeconds" - ${topUp.seconds}) WHERE "id" = ${topUp.userId}`;
	console.log(`[Polar] top-up ${order.id} refunded for ${topUp.userId}`);
}

async function grantSelfHostLicense(
	tx: Prisma.TransactionClient,
	order: PolarOrder,
) {
	const user = await resolveUserForSubscription(
		tx,
		order as unknown as PolarSubscription,
	);
	if (!user) {
		console.error(
			`[Polar] order.paid: could not match self-host order ${order.id} to a user`,
		);
		return;
	}
	await tx.user.update({
		where: { id: user.id },
		data: {
			selfHostLicensedAt: user.selfHostLicensedAt ?? new Date(),
			selfHostOrderId: order.id,
			polarCustomerId:
				user.polarCustomerId ?? order.customer_id ?? order.customer?.id,
		},
	});
	console.log(`[Polar] self-host license granted to ${user.id}`);
}

async function revokeSelfHostLicense(
	tx: Prisma.TransactionClient,
	order: PolarOrder,
) {
	// Partial refunds keep the license; only a full refund takes it away.
	if (order.status !== "refunded") return;
	const user = await tx.user.findUnique({
		where: { selfHostOrderId: order.id },
		select: { id: true },
	});
	if (!user) return;
	await tx.user.update({
		where: { id: user.id },
		data: { selfHostLicensedAt: null, selfHostOrderId: null },
	});
	await tx.selfHostConfig.updateMany({
		where: { userId: user.id, user: { is: { NOT: activeProFilter() } } },
		data: { enabled: false },
	});
	console.log(`[Polar] self-host license revoked for ${user.id} (refund)`);
	return user.id;
}

interface PolarWebhookEvent {
	type: string;
	data: Record<string, unknown>;
}

/**
 * Process one verified webhook delivery, exactly once. Returns false when this
 * delivery id was already processed (caller should still 200).
 */
export async function processPolarWebhook(
	deliveryId: string,
	event: PolarWebhookEvent,
): Promise<boolean> {
	const result = await prisma.$transaction(async (tx) => {
		const { count } = await tx.processedWebhookEvent.createMany({
			data: { id: deliveryId, type: event.type },
			skipDuplicates: true,
		});
		if (count === 0) return { processed: false };

		let invalidateUserId: string | undefined;
		switch (event.type) {
			case "subscription.created":
			case "subscription.active":
			case "subscription.updated":
			case "subscription.uncanceled":
			case "subscription.canceled":
			case "subscription.revoked":
				await applySubscription(
					tx,
					event.data as unknown as PolarSubscription,
					event.type,
				);
				break;

			case "order.paid": {
				const order = event.data as unknown as PolarOrder;
				if (isSelfHostOrder(order)) {
					await grantSelfHostLicense(tx, order);
					break;
				}
				const topUpSeconds = topUpSecondsForOrder(order);
				if (topUpSeconds > 0) {
					await grantTopUp(tx, order, topUpSeconds);
					break;
				}
				// Renewal payment: the embedded subscription carries the NEW billing
				// period; syncing it rolls the usage window onto a fresh period row.
				if (order.subscription) {
					await applySubscription(tx, order.subscription, event.type);
				}
				break;
			}

			case "order.refunded": {
				const order = event.data as unknown as PolarOrder;
				if (isSelfHostOrder(order)) {
					invalidateUserId = await revokeSelfHostLicense(tx, order);
				} else if (topUpSecondsForOrder(order) > 0) {
					await revokeTopUp(tx, order);
				}
				break;
			}

			default:
				// Ignore everything else (still recorded for dedupe).
				break;
		}

		return { processed: true, invalidateUserId };
	});
	if (result.invalidateUserId) invalidateInfraCache(result.invalidateUserId);
	return result.processed;
}

// Checkout + customer portal

export type CheckoutProduct = "pro" | "selfhost" | TopUpPack;

/** Create a Polar checkout (Pro subscription or the one-time self-host
 *  license); returns the hosted checkout URL. */
export async function createCheckout(
	user: { id: string; email: string },
	product: CheckoutProduct = "pro",
): Promise<string> {
	const productId =
		product === "selfhost"
			? process.env.POLAR_SELFHOST_PRODUCT_ID
			: product === "pro"
				? process.env.POLAR_PRO_PRODUCT_ID
				: process.env[TOP_UP_PACKS[product].env];
	if (!productId) throw new Error("POLAR_NOT_CONFIGURED");

	const webUrl = process.env.WEB_URL || "http://localhost:3000";
	const successUrl =
		product === "selfhost"
			? `${webUrl}/dashboard/settings?section=selfhost&checkout=success`
			: product === "pro"
				? `${webUrl}/dashboard/settings?checkout=success`
				: `${webUrl}/dashboard/home?topup=success`;

	// Trailing slash is required - Polar 307-redirects /checkouts to /checkouts/,
	// and the redirect drops the authed POST body.
	const data = await polarPost("/checkouts/", {
		products: [productId],
		external_customer_id: user.id,
		customer_email: user.email,
		metadata: { userId: user.id },
		success_url: successUrl,
	});

	if (!data?.url) throw new Error("POLAR_CHECKOUT_FAILED");
	return data.url as string;
}

/** Customer portal URL (manage/cancel subscription, invoices). */
export async function createCustomerPortal(userId: string): Promise<string> {
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: userId },
		select: { id: true, polarCustomerId: true },
	});

	// Trailing slash required (see checkout note) - avoids Polar's 307 redirect.
	const data = await polarPost("/customer-sessions/", {
		...(user.polarCustomerId
			? { customer_id: user.polarCustomerId }
			: { external_customer_id: user.id }),
	});

	if (!data?.customer_portal_url) throw new Error("POLAR_PORTAL_FAILED");
	return data.customer_portal_url as string;
}
