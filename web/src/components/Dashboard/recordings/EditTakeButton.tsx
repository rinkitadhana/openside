import { FiScissors } from "react-icons/fi";
import { Link } from "react-router-dom";
import { useEntitlements } from "@/hooks/useUsage";

const EditTakeButton = ({ sessionId }: { sessionId: string }) => {
  const { data: entitlements } = useEntitlements();
  const locked = entitlements?.editor === false;

  return (
    <Link
      to={`/dashboard/editor/${sessionId}`}
      title={locked ? "Editing requires Pro or Self-host" : undefined}
      className="flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3 text-xs font-medium text-background transition-opacity hover:opacity-85"
    >
      <FiScissors className="size-3.5" />
      Edit
      {locked && (
        <span className="rounded bg-background/20 px-1 text-[10px] font-semibold uppercase tracking-wide">
          Paid
        </span>
      )}
    </Link>
  );
};

export default EditTakeButton;
