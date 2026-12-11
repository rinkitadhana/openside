import { memo, type ComponentProps } from "react";
import { isAxiosError } from "axios";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "@clerk/react";
import { Loader2 } from "lucide-react";
import { BsFillRecordCircleFill } from "react-icons/bs";

import { Button } from "@/components/shared/ui/button";
import type { AuthMode } from "@/components/auth/AuthModal";
import { type CheckoutProduct, useCreateCheckout } from "@/hooks/useUsage";
import { isMarketingPreview } from "@/lib/marketingPreview";
import { toast } from "@/lib/toast";

// These components read Clerk's auth state themselves so the auth check runs in
// the background without re-rendering the whole landing page. While Clerk is
// still loading we keep the page interactive and just show a spinner inside the
// buttons.

type OpenAuth = (mode: AuthMode) => void;

const headerButtonClass =
  "w-[104px] rounded-lg bg-foreground text-background hover:bg-foreground/90 sm:w-[132px]";
const previewHint = "Sign-in is unavailable in the local marketing preview";

const AuthenticatedHeaderCTA = memo(
  ({ onOpenAuth }: { onOpenAuth: OpenAuth }) => {
    const { isSignedIn, isLoaded } = useAuth();

    if (!isLoaded) {
      return (
        <Button
          disabled
          className={headerButtonClass}
        >
          <Loader2 className="animate-spin" />
        </Button>
      );
    }

    if (isSignedIn) {
      return (
        <Button
          className={headerButtonClass}
          asChild
        >
          <Link to="/dashboard/home">Dashboard</Link>
        </Button>
      );
    }

    return (
      <Button
        className={headerButtonClass}
        onClick={() => onOpenAuth("signup")}
      >
        Get Started
      </Button>
    );
  },
);
AuthenticatedHeaderCTA.displayName = "AuthenticatedHeaderCTA";

const PreviewHeaderCTA: (
  props: ComponentProps<typeof AuthenticatedHeaderCTA>,
) => React.JSX.Element = () => (
  <Button
    disabled
    title={previewHint}
    className={`${headerButtonClass} disabled:pointer-events-auto disabled:cursor-not-allowed`}
  >
    Get Started
  </Button>
);

export const HeaderAuthCTA = isMarketingPreview
  ? PreviewHeaderCTA
  : AuthenticatedHeaderCTA;

// The hero's "Start Recording" button. Reads Clerk auth itself so the check
// stays isolated from the rest of the (animated) hero. Signed in → straight to
// the dashboard. Signed out → open the auth modal.
const RecordingButton = (props: ComponentProps<"button">) => (
  <button type="button" {...props}>
    <BsFillRecordCircleFill
      className={isMarketingPreview ? "size-4 text-red-500" : "size-4 animate-pulse text-red-500"}
    />
    Start Recording
  </button>
);

const AuthenticatedStartRecordingCTA = memo(
  ({ className, onOpenAuth }: { className: string; onOpenAuth: OpenAuth }) => {
    const { isSignedIn, isLoaded } = useAuth();
    const navigate = useNavigate();

    const handleClick = () => {
      if (!isLoaded) return;
      if (isSignedIn) {
        navigate("/dashboard/home");
        return;
      }
      onOpenAuth("signup");
    };

    return (
      <RecordingButton
        onClick={handleClick}
        disabled={!isLoaded}
        className={className}
      />
    );
  },
);
AuthenticatedStartRecordingCTA.displayName = "AuthenticatedStartRecordingCTA";

const PreviewStartRecordingCTA = ({
  className,
}: ComponentProps<typeof AuthenticatedStartRecordingCTA>) => (
  <RecordingButton
    disabled
    title={previewHint}
    className={`${className} disabled:cursor-not-allowed disabled:opacity-50`}
  />
);

export const StartRecordingCTA = isMarketingPreview
  ? PreviewStartRecordingCTA
  : AuthenticatedStartRecordingCTA;

// The pricing-card button. Reads Clerk auth itself so the check stays isolated
// from the rest of the landing page. Signed out → open the auth modal. Signed in
// → Pro / Self-host start a Polar checkout, everything else goes to the dashboard.
const AuthenticatedPricingCTA = memo(
  ({
    label,
    product,
    className,
    onOpenAuth,
  }: {
    label: string;
    product?: CheckoutProduct;
    className: string;
    onOpenAuth: OpenAuth;
  }) => {
    const { isSignedIn, isLoaded } = useAuth();
    const navigate = useNavigate();
    const checkout = useCreateCheckout();

    const handleClick = () => {
      if (!isLoaded) return;
      if (!isSignedIn) {
        onOpenAuth("signup");
        return;
      }
      if (product) {
        checkout.mutate(product, {
          onSuccess: (url) => {
            window.location.href = url;
          },
          onError: (error) => {
            // Already owns the self-host license - send them to set it up.
            if (isAxiosError(error) && error.response?.status === 409) {
              navigate("/dashboard/settings?section=selfhost");
              return;
            }
            toast.error("Couldn't start checkout. Try again in a moment.");
          },
        });
        return;
      }
      navigate("/dashboard/home");
    };

    const busy = checkout.isPending;

    return (
      <button
        type="button"
        onClick={handleClick}
        disabled={!isLoaded || busy}
        className={className}
      >
        {busy ? "Starting..." : label}
      </button>
    );
  },
);
AuthenticatedPricingCTA.displayName = "AuthenticatedPricingCTA";

const PreviewPricingCTA = ({
  label,
  className,
}: ComponentProps<typeof AuthenticatedPricingCTA>) => (
  <button
    type="button"
    disabled
    title={previewHint}
    className={`${className} disabled:cursor-not-allowed disabled:opacity-50`}
  >
    {label}
  </button>
);

export const PricingCTA = isMarketingPreview
  ? PreviewPricingCTA
  : AuthenticatedPricingCTA;
