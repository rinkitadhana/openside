import { useQuery } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import api from "@/lib/axiosInstance";

interface ApiResult<T> {
  data: T;
  message?: string;
}

export interface ReviewComment {
  id: string;
  authorName: string;
  text: string;
  timeMs: number;
  createdAt: string;
}

interface PublicReview {
  title: string;
  editVersion: number;
  durationMs: number;
  mediaUrl: string;
  comments: ReviewComment[];
}

interface OwnerReview {
  exportId: string;
  token: string | null;
  createdAt: string;
  comments: ReviewComment[];
  export: {
    editVersion: number;
    quality: number;
    durationMs: number;
    createdAt: string;
  };
}

interface EditVersion {
  version: number;
  savedAt: string;
  current: boolean;
}

const editPath = (sessionId: string, editId: string) =>
  `/editor/${sessionId}/edits/${editId}`;

export const editReviewsKey = (sessionId: string, editId: string) =>
  ["edit-reviews", sessionId, editId] as const;

export function useEditReviews(sessionId: string, editId: string) {
  return useQuery({
    queryKey: editReviewsKey(sessionId, editId),
    queryFn: async () => {
      const { data } = await api.get<ApiResult<OwnerReview[]>>(
        `${editPath(sessionId, editId)}/reviews`,
      );
      return data.data;
    },
    refetchInterval: 15_000,
    retry: false,
  });
}

export function useEditVersions(
  sessionId: string,
  editId: string,
  currentVersion: number,
) {
  return useQuery({
    queryKey: ["edit-versions", sessionId, editId, currentVersion],
    queryFn: async () => {
      const { data } = await api.get<ApiResult<EditVersion[]>>(
        `${editPath(sessionId, editId)}/versions`,
      );
      return data.data;
    },
    retry: false,
  });
}

export async function restoreEditVersion(
  sessionId: string,
  editId: string,
  version: number,
  baseVersion: number,
) {
  await api.post(
    `${editPath(sessionId, editId)}/versions/${version}/restore`,
    { baseVersion },
  );
}

export async function publishEditReview(
  sessionId: string,
  editId: string,
  exportId: string,
) {
  await api.post(`${editPath(sessionId, editId)}/reviews/${exportId}`);
}

export async function revokeEditReview(
  sessionId: string,
  editId: string,
  exportId: string,
) {
  await api.delete(`${editPath(sessionId, editId)}/reviews/${exportId}`);
}

export const publicReviewKey = (token: string) => ["public-edit-review", token] as const;

export function usePublicEditReview(token: string) {
  return useQuery({
    queryKey: publicReviewKey(token),
    queryFn: async () => {
      const { data } = await api.get<ApiResult<PublicReview>>(`/edit-review/${token}`);
      return data.data;
    },
    retry: false,
    // A refresh returns a newly signed source and restarts the player.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 60_000,
    gcTime: 0,
  });
}

export async function postEditReviewComment(
  token: string,
  comment: Pick<ReviewComment, "authorName" | "text" | "timeMs">,
) {
  const { data } = await api.post<ApiResult<ReviewComment>>(
    `/edit-review/${token}/comments`,
    comment,
  );
  return data.data;
}

export function reviewError(error: unknown, fallback: string) {
  return isAxiosError<ApiResult<unknown>>(error)
    ? error.response?.data?.message ?? fallback
    : fallback;
}
