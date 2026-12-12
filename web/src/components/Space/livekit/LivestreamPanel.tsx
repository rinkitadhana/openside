import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Radio } from "lucide-react";
import { type FormEvent, useState } from "react";
import PricingModal from "@/components/Dashboard/PricingModal";
import { useEntitlements } from "@/hooks/useUsage";
import api from "@/lib/axiosInstance";

const destinations = { youtube: "YouTube", twitch: "Twitch" } as const;
type Destination = keyof typeof destinations;

type Livestream = {
  destination: Destination | null;
  status:
    | "idle"
    | "starting"
    | "live"
    | "reconnecting"
    | "stopping"
    | "stopped"
    | "failed"
    | "unavailable";
};

const health: Record<Livestream["status"], string> = {
  idle: "Off air",
  starting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  stopping: "Stopping",
  stopped: "Stopped",
  failed: "Stream failed",
  unavailable: "Status unavailable",
};

type ApiResponse = { data: Livestream };
type PendingAction = "start" | "stop";

function actionError(error: unknown, action: PendingAction): string {
  if (
    isAxiosError<{ message?: string }>(error) &&
    error.response?.data?.message
  ) {
    return error.response.data.message;
  }
  return action === "start"
    ? "Could not start the livestream. Checking its status."
    : "Could not confirm the livestream stopped. Checking its status.";
}

export default function LivestreamPanel({ spaceId }: { spaceId: string }) {
  const client = useQueryClient();
  const entitlements = useEntitlements();
  const queryKey = ["livestream", spaceId];
  const route = `/space/${spaceId}/livestream`;
  const [destination, setDestination] = useState<Destination>("youtube");
  const [streamKey, setStreamKey] = useState("");
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pricingOpen, setPricingOpen] = useState(false);
  const stream = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      (await api.get<ApiResponse>(route, { signal })).data.data,
    refetchInterval: 5_000,
    retry: false,
  });

  const status = stream.isError ? "unavailable" : stream.data?.status;
  const activeDestination = stream.data?.destination;
  const canStartInCurrentState =
    status === "idle" || status === "stopped" || status === "failed";
  const mayStart = canStartInCurrentState && entitlements.data?.livestream === true;
  const mayStop = !!activeDestination && !canStartInCurrentState && status !== "stopping";
  const activeLabel = activeDestination ? destinations[activeDestination] : "";

  const start = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = streamKey.trim();
    if (pending || !mayStart || !key) return;
    setPending("start");
    setError(null);
    setStreamKey("");
    await client.cancelQueries({ queryKey });
    try {
      const response = await api.post<ApiResponse>(route, {
        destination,
        streamKey: key,
      });
      client.setQueryData(queryKey, response.data.data);
    } catch (cause) {
      setError(actionError(cause, "start"));
    } finally {
      setPending(null);
      void client.invalidateQueries({ queryKey });
    }
  };

  const stop = async () => {
    if (pending || !mayStop) return;
    setPending("stop");
    setError(null);
    await client.cancelQueries({ queryKey });
    try {
      const response = await api.delete<ApiResponse>(route);
      client.setQueryData(queryKey, response.data.data);
    } catch (cause) {
      setError(actionError(cause, "stop"));
    } finally {
      setPending(null);
      void client.invalidateQueries({ queryKey });
    }
  };

  return (
    <section
      aria-label="Livestream"
      className="flex flex-col gap-3 rounded-xl border border-border bg-background p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Radio aria-hidden="true" size={15} />
          Livestream
        </h4>
        <span
          role="status"
          className="flex items-center gap-1.5 text-xs font-medium text-foreground/70"
        >
          {status === "live" && (
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-destructive"
            />
          )}
          {status ? health[status] : "Checking status"}
        </span>
      </div>

      {canStartInCurrentState && !mayStart && (
        <p className="text-xs text-foreground/70">
          {entitlements.isPending ? "Checking plan access…" : entitlements.isError ? (
            "Couldn't check plan access. Try reopening Space Details."
          ) : (
            <>Starting a livestream requires Pro or Self-host.{" "}
              <button type="button" onClick={() => setPricingOpen(true)} className="cursor-pointer underline">
                See plans
              </button>
            </>
          )}
        </p>
      )}

      {mayStart ? (
        <form
          onSubmit={(event) => void start(event)}
          className="flex flex-col gap-2.5"
        >
          {status === "failed" && (
            <p className="text-xs text-foreground/70">
              {activeLabel || "The destination"} could not receive the stream.
              Check the key and try again.
            </p>
          )}
          <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
            Destination
            <select
              value={destination}
              onChange={(event) =>
                setDestination(
                  event.target.value === "twitch" ? "twitch" : "youtube",
                )
              }
              disabled={!!pending}
              className="rounded-lg border border-border bg-muted px-2.5 py-1.5 text-sm text-foreground"
            >
              <option value="youtube">YouTube</option>
              <option value="twitch">Twitch</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
            Stream key
            <input
              value={streamKey}
              onChange={(event) => setStreamKey(event.target.value)}
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={256}
              disabled={!!pending}
              required
              placeholder="Enter your destination's stream key"
              className="rounded-lg border border-border bg-muted px-2.5 py-1.5 text-sm text-foreground"
            />
          </label>
          <p className="text-xs text-foreground/65">
            Starting sends this room’s video and audio to{" "}
            {destinations[destination]}.
          </p>
          <button
            type="submit"
            disabled={!!pending || !streamKey.trim()}
            className="cursor-pointer self-start rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending === "start" ? "Starting…" : "Start livestream"}
          </button>
        </form>
      ) : (
        <>
          {activeLabel && (
            <p className="text-xs text-foreground/70">{activeLabel}</p>
          )}
          {mayStop && (
            <button
              type="button"
              onClick={() => void stop()}
              disabled={!!pending}
              className="cursor-pointer self-start rounded-lg border border-border bg-muted px-3 py-1.5 text-xs font-semibold text-foreground transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pending === "stop" ? "Stopping…" : "Stop livestream"}
            </button>
          )}
        </>
      )}

      <PricingModal open={pricingOpen} onClose={() => setPricingOpen(false)} />

      {error && (
        <p role="alert" className="text-xs text-foreground/80">
          {error}
        </p>
      )}
    </section>
  );
}
