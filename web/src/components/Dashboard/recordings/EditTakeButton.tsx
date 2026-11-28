import { useState } from "react";
import { FiScissors } from "react-icons/fi";
import { useNavigate } from "react-router-dom";
import PricingModal from "@/components/Dashboard/PricingModal";
import { useEntitlements } from "@/hooks/useUsage";
import { toast } from "@/lib/toast";

/**
 * Opens a meeting take in the editor. Pro and self-host only: on the free plan
 * it shows the plan picker instead. The server enforces this too
 * (EDITOR_REQUIRES_PRO).
 */
const EditTakeButton = ({ sessionId }: { sessionId: string }) => {
  const navigate = useNavigate();
  const { data: entitlements } = useEntitlements();
  const locked = entitlements ? !entitlements.editor : false;
  const [pricingOpen, setPricingOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (locked) {
            toast.error("The editor is a Pro feature.");
            setPricingOpen(true);
          } else {
            navigate(`/dashboard/editor/${sessionId}`);
          }
        }}
        title={locked ? "The editor is on Pro and self-host" : undefined}
        className="flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-85 cursor-pointer"
      >
        <FiScissors className="size-3.5" />
        Edit
        {locked && (
          <span className="rounded bg-background/20 px-1 text-[10px] font-semibold uppercase tracking-wide">
            Pro
          </span>
        )}
      </button>
      <PricingModal open={pricingOpen} onClose={() => setPricingOpen(false)} />
    </>
  );
};

export default EditTakeButton;
