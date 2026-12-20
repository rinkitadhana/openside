/**
 * Plan usage + entitlements, straight from the server. The client NEVER
 * decides plan limits itself - it only renders what these endpoints return.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import api from "@/lib/axiosInstance";

export interface Usage {
  plan: "demo" | "pro" | "selfhost";
  /** Paying for Pro - stays true while recording on their own keys. */
  subscribed: boolean;
  /** Owns the one-time self-host license. */
  self_host_licensed: boolean;
  used: number;
  limit: number | null;
  remaining: number | null;
  /** Purchased Pro top-up time left (seconds), included in `remaining`. */
  top_up: number;
  resets_at: string | null;
  exhausted: boolean;
  /** True when ≤2 minutes of metered credit remain. */
  warning: boolean;
}

export const hasSelfHostAccess = (usage?: Usage) =>
  !!(usage?.subscribed || usage?.self_host_licensed);

interface Entitlements {
  plan: "demo" | "pro" | "selfhost";
  metered: boolean;
  recordingSecondsLimit: number | null;
  resetsAt: string | null;
  watermark: boolean;
  cloudBackupAllowed: boolean;
  /** Max resolution as its short side (720 = 720p). */
  maxVideoHeight: number;
  maxFps: number;
  maxAudioSampleRate: number;
  multitrack: boolean;
  /** Upload an existing video as a recording (Pro or Self-host). */
  videoUpload: boolean;
  /** Largest uploadable video in bytes (Pro 2 GB, self-host 5 GB, 0 = none). */
  maxUploadBytes: number;
  retentionHours: number | null;
  /** The browser editor + exports (Pro or Self-host). */
  editor: boolean;
  studioPreview: boolean;
  livestream: boolean;
}

export const useUsage = (enabled = true) =>
  useQuery({
    queryKey: ["usage"],
    queryFn: async () => {
      const { data } = await api.get<{ data: Usage }>("/usage");
      return data.data;
    },
    enabled,
    staleTime: 30_000,
  });

export const useEntitlements = (enabled = true) =>
  useQuery({
    queryKey: ["entitlements"],
    queryFn: async () => {
      const { data } = await api.get<{ data: Entitlements }>(
        "/usage/entitlements",
      );
      return data.data;
    },
    enabled,
    staleTime: 60_000,
  });

/**
 * Heartbeat sent while recording. Response is the fresh usage snapshot;
 * `data === null` means the session isn't metered (self-host).
 */
export const sendUsageHeartbeat = async (
  sessionId: string,
): Promise<Usage | null> => {
  const { data } = await api.post<{ data: Usage | null }>("/usage/heartbeat", {
    sessionId,
  });
  return data.data;
};

export type CheckoutProduct =
  | "pro"
  | "selfhost"
  | "topup_5h"
  | "topup_10h"
  | "topup_25h";

export const useCreateCheckout = () =>
  useMutation({
    mutationFn: async (product: CheckoutProduct = "pro") => {
      const { data } = await api.post<{ data: { url: string } }>(
        "/billing/checkout",
        { product },
      );
      return data.data.url;
    },
  });

export const useBillingPortal = () =>
  useMutation({
    mutationFn: async () => {
      const { data } = await api.post<{ data: { url: string } }>(
        "/billing/portal",
      );
      return data.data.url;
    },
  });

// Self-host settings

interface SelfHostConfigView {
  enabled: boolean;
  livekitUrl: string;
  livekitApiKey: string; // masked
  r2AccountId: string;
  r2AccessKeyId: string; // masked
  r2Bucket: string;
  /** Masked Groq key for editor transcripts; null when none is saved. */
  groqApiKey: string | null;
  lastValidatedAt: string | null;
}

export interface SelfHostConfigInput {
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
  r2AccountId: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
  r2Bucket: string;
}

const invalidatePlanQueries = (
  queryClient: ReturnType<typeof useQueryClient>,
) => {
  queryClient.invalidateQueries({ queryKey: ["usage"] });
  queryClient.invalidateQueries({ queryKey: ["entitlements"] });
  queryClient.invalidateQueries({ queryKey: ["selfhost-config"] });
  queryClient.invalidateQueries({ queryKey: ["final-outputs"] });
  queryClient.invalidateQueries({ queryKey: ["screen-recordings"] });
};

export const useSelfHostConfig = () =>
  useQuery({
    queryKey: ["selfhost-config"],
    queryFn: async () => {
      const { data } = await api.get<{ data: SelfHostConfigView | null }>(
        "/settings/selfhost",
      );
      return data.data;
    },
  });

export const useSaveSelfHostConfig = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: SelfHostConfigInput) => {
      const { data } = await api.put<{ data: SelfHostConfigView }>(
        "/settings/selfhost",
        input,
      );
      return data.data;
    },
    onSuccess: () => invalidatePlanQueries(queryClient),
  });
};

export const useToggleSelfHost = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) => {
      const { data } = await api.patch<{ data: SelfHostConfigView }>(
        "/settings/selfhost",
        { enabled },
      );
      return data.data;
    },
    onSuccess: () => invalidatePlanQueries(queryClient),
  });
};

export const useDeleteSelfHostConfig = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.delete("/settings/selfhost");
    },
    onSuccess: () => invalidatePlanQueries(queryClient),
  });
};

/** Save (validated) or remove the Groq key used for editor transcripts
 *  (Whisper) of recordings made on the user's own servers. */
export const useSetGroqKey = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (apiKey: string | null) => {
      if (apiKey === null) {
        await api.delete("/settings/selfhost/groq");
        return;
      }
      await api.put("/settings/selfhost/groq", { apiKey });
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["selfhost-config"] }),
  });
};
