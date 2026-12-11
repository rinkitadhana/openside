import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import api from "@/lib/axiosInstance";
import { toast } from "@/lib/toast";

type ActiveReviewLink = {
  exportId: string;
  createdAt: string;
  export: { editId: string; editVersion: number; edit: { name: string } };
};

export default function ManageExistingReviewLinks({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient();
  const queryKey = ["active-review-links", sessionId];
  const route = `/editor/${sessionId}`;
  const links = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      (await api.get<{ data: ActiveReviewLink[] }>(`${route}/review-links`, { signal })).data.data,
  });
  const revoke = useMutation({
    mutationFn: (review: ActiveReviewLink) =>
      api.delete(`${route}/edits/${review.export.editId}/reviews/${review.exportId}`),
    onSuccess: async (_response, review) => {
      queryClient.setQueryData<ActiveReviewLink[]>(queryKey, (current) =>
        current?.filter((link) => link.exportId !== review.exportId),
      );
      await queryClient.invalidateQueries({ queryKey });
      toast.success("Review link revoked.");
    },
    onError: () => toast.error("Couldn't revoke the review link."),
  });

  if (links.isError) {
    return (
      <p role="alert" className="text-sm text-fg-muted">
        Couldn't load existing review links.{" "}
        <button type="button" className="underline" onClick={() => void links.refetch()}>
          Try again
        </button>
      </p>
    );
  }
  if (!links.data?.length) return null;

  return (
    <section className="w-full max-w-md space-y-2 rounded-lg border border-border p-3 text-left">
      <h2 className="text-sm font-semibold">Existing review links</h2>
      <ul className="max-h-48 divide-y divide-border overflow-y-auto">
        {links.data.map((review) => (
          <li key={review.exportId} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span className="min-w-0">
              <span className="block truncate font-medium">{review.export.edit.name}</span>
              <span className="text-xs text-fg-muted">
                Version {review.export.editVersion} · {new Date(review.createdAt).toLocaleDateString()}
              </span>
            </span>
            <button
              type="button"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(review)}
              className="shrink-0 rounded-md border border-border px-2 py-1.5 hover:bg-muted disabled:opacity-50"
            >
              Revoke link
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
