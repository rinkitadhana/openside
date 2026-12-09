import "./lib/load-env.ts";
import { createServer } from "node:http";
import cors from "cors";
import express, { type Request, type Response } from "express";
import { adminRoutes } from "./admin/index.ts";
import { logFfmpegAvailability } from "./lib/ffmpeg-check.ts";
import { startMaintenance } from "./lib/maintenance.ts";
import { apiLimiter, getTrustProxyHops } from "./lib/rate-limit.ts";
import authRouter from "./routes/auth-route.ts";
import billingRouter from "./routes/billing-route.ts";
import { publicEditReviewRouter } from "./routes/edit-review-route.ts";
import editorRouter from "./routes/editor-route.ts";
import finalOutputRouter from "./routes/final-output-route.ts";
import livekitRouter from "./routes/livekit-route.ts";
import participantRouter from "./routes/participant-route.ts";
import recordingRequestRouter from "./routes/recording-request-route.ts";
import recordingRouter from "./routes/recording-route.ts";
import searchRouter from "./routes/search-route.ts";
import settingsRouter from "./routes/settings-route.ts";
import spaceRouter from "./routes/space-route.ts";
import usageRouter from "./routes/usage-route.ts";
import { initSocket } from "./sockets/index.ts";

const app = express();
const PORT = process.env.PORT || 4000;

// Trust a fixed number of proxy hops so req.ip is the real client behind the
// platform proxy - required for the per-IP rate limiter to key on the caller
// rather than the proxy. A hop COUNT (not `true`) keeps X-Forwarded-For
// unspoofable past our own proxies.
app.set("trust proxy", getTrustProxyHops());

// CORS must run before the routers so browser routes (e.g. billing checkout)
// get the headers on their preflight. It doesn't touch the body, so it's safe
// ahead of the raw-body webhook routers below.
app.use(
	cors({
		origin: process.env.WEB_URL || "http://localhost:3000",
		methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
		allowedHeaders: ["Content-Type", "Authorization"],
		credentials: true,
		optionsSuccessStatus: 204, // for legacy browser support
	}),
);

// LiveKit webhooks must be mounted BEFORE express.json(): the WebhookReceiver
// verifies the signature against the raw request body, so it cannot be parsed.
app.use("/api/livekit", livekitRouter);

// Polar webhooks also verify the signature against the raw body - mount the
// billing router before express.json() too (only its /webhook route uses raw).
app.use("/api/billing", billingRouter);

//middlewares
// Editor saves carry a whole cut list (Remove pauses on a long show can make
// thousands of cuts), so they get a bigger body limit than everything else.
// The global parser below skips a body that's already been parsed.
app.use("/api/editor", express.json({ limit: "2mb" }));
app.use(express.json());

// Broad per-IP rate-limit backstop for the JSON API. Mounted here so the
// signature-verified webhook routers above (raw body) are never throttled.
app.use("/api", apiLimiter);

//routes
app.get("/", (req: Request, res: Response) => {
	res.send("Openside is live :D");
});
app.use("/api/auth", authRouter);
app.use("/api/recording", recordingRouter);
app.use("/api/recording-requests", recordingRequestRouter);
app.use("/api/space", spaceRouter);
app.use("/api/participant", participantRouter);
app.use("/api/output", finalOutputRouter);
app.use("/api/editor", editorRouter);
app.use("/api/edit-review", publicEditReviewRouter);
app.use("/api/usage", usageRouter);
app.use("/api/search", searchRouter);
app.use("/api/settings", settingsRouter);
app.use("/admin/v1", adminRoutes);

const httpServer = createServer(app);

initSocket(httpServer);

httpServer.listen(PORT, () => {
	console.log(`Server running on http://localhost:${PORT} :D`);
	logFfmpegAvailability("API");
	startMaintenance();
});
