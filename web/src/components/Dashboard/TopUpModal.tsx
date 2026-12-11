import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Clock, X } from "lucide-react";
import { toast } from "@/lib/toast";
import { backdropMotion, panelMotion, usePresence } from "@/hooks/usePresence";
import { type CheckoutProduct, useCreateCheckout } from "@/hooks/useUsage";

const PACKS: {
  id: CheckoutProduct;
  hours: number;
  price: string;
  perHour: string;
  best?: boolean;
}[] = [
  { id: "topup_5h", hours: 5, price: "$3.99", perHour: "$0.80/hr" },
  { id: "topup_10h", hours: 10, price: "$6.99", perHour: "$0.70/hr" },
  {
    id: "topup_25h",
    hours: 25,
    price: "$14.99",
    perHour: "$0.60/hr",
    best: true,
  },
];

/** Pro top-up packs: extra recording time on top of the monthly 20 hours. */
const TopUpModal = ({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) => {
  const checkout = useCreateCheckout();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const { rendered, isClosing } = usePresence(open);
  if (!rendered) return null;

  const buy = (pack: CheckoutProduct) =>
    checkout.mutate(pack, {
      onSuccess: (url) => {
        window.location.href = url;
      },
      onError: () =>
        toast.error("Couldn't start checkout. Try again in a moment."),
    });

  return createPortal(
    <div
      className={`fixed inset-0 z-[100] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm ${backdropMotion(isClosing)}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="topup-title"
      onClick={onClose}
    >
      <div
        className={`relative w-full max-w-md rounded-2xl border border-border/50 bg-background p-5 sm:p-6 ${panelMotion(isClosing)}`}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 flex size-8 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-muted hover:text-foreground"
        >
          <X size={16} />
        </button>

        <h2
          id="topup-title"
          className="text-base font-semibold text-foreground"
        >
          Add recording time
        </h2>
        <p className="mt-0.5 pr-8 text-sm text-fg-muted">
          Used after your monthly 20 hours run out. Top-up time never expires.
        </p>

        <div className="mt-5 flex flex-col gap-2">
          {PACKS.map((pack) => {
            const pending =
              checkout.isPending && checkout.variables === pack.id;
            return (
              <button
                key={pack.id}
                type="button"
                disabled={checkout.isPending}
                onClick={() => buy(pack.id)}
                className="flex cursor-pointer items-center gap-3 rounded-xl border border-border/50 bg-primary p-3 text-left transition-colors hover:border-fg-faint disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-fg-muted">
                  <Clock size={16} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {pack.hours} hours
                    </span>
                    {pack.best && (
                      <span className="rounded-md bg-success/10 px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wide text-success ring-1 ring-success/25">
                        Best value
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-fg-subtle">{pack.perHour}</span>
                </span>
                <span className="text-sm font-semibold tabular-nums text-foreground">
                  {pending ? "Opening…" : pack.price}
                </span>
              </button>
            );
          })}
        </div>

        <p className="mt-4 text-xs text-fg-subtle">
          One-time payment through Polar. No subscription change.
        </p>
      </div>
    </div>,
    document.body,
  );
};

export default TopUpModal;
