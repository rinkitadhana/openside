/**
 * Settings - sectioned: Profile, Appearance, Plan & billing, Self-host,
 * Recording (the last shared with the in-call settings dialog).
 *
 * Everything shown comes from the server. Profile edits (name and avatar) and
 * the recording preference use optimistic updates so the UI reacts
 * instantly and rolls back on failure. Email is the Clerk login identity and is
 * read-only here. Secrets (self-host keys) are never shown back - only masked.
 */

import { selfHostNotice } from "@/lib/paidFeatures";
import { isAxiosError } from "axios";
import {
  ArrowUpRight,
  Check,
  CreditCard,
  Loader2,
  Lock,
  Monitor,
  Moon,
  Palette,
  Server,
  Sun,
  Upload,
  User as UserIcon,
  Video,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useGetMe } from "@/hooks/useUserQuery";
import RecordingSettings from "@/components/settings/RecordingSettings";
import Switch from "@/components/shared/ui/switch";
import {
  useRemoveAvatar,
  useUpdateProfile,
  useUploadAvatar,
} from "@/hooks/useProfile";
import {
  useBillingPortal,
  useCreateCheckout,
  useDeleteSelfHostConfig,
  useSaveSelfHostConfig,
  useSelfHostConfig,
  hasSelfHostAccess,
  useSetGroqKey,
  useToggleSelfHost,
  useUsage,
  type SelfHostConfigInput,
} from "@/hooks/useUsage";

type SectionId =
  | "profile"
  | "appearance"
  | "billing"
  | "selfhost"
  | "recording";

const SECTIONS: { id: SectionId; label: string; icon: typeof UserIcon }[] = [
  { id: "profile", label: "Profile", icon: UserIcon },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "billing", label: "Plan & billing", icon: CreditCard },
  { id: "selfhost", label: "Self-host", icon: Server },
  { id: "recording", label: "Recording", icon: Video },
];

const PLAN_LABELS: Record<string, string> = {
  demo: "Demo",
  pro: "Pro",
  selfhost: "Self-host",
};

const PLAN_NOTES: Record<string, string> = {
  demo: "15 minutes of recording credit, 720p, watermark, recordings kept for 48 hours.",
  pro: "20 hours every month, 4K, no watermark, optional cloud backup and 30 days of managed storage. When Pro ends, Demo’s 48-hour limit applies from the end of each managed recording. Download older recordings before Pro ends or they may be deleted immediately.",
  selfhost:
    "All paid tools included. Connect your LiveKit and R2 keys for unlimited recording without a watermark.",
};

function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  const seconds = Math.floor(totalSeconds % 60);
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

// A small accessible on/off switch.
const Avatar = ({
  src,
  name,
  size = 64,
}: {
  src?: string | null;
  name?: string;
  size?: number;
}) => {
  const initials = (name || "U")
    .split(" ")
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <span
      className="flex items-center justify-center overflow-hidden rounded-full bg-muted text-lg font-semibold text-foreground ring-1 ring-border/50"
      style={{
        width: size,
        height: size,
      }}
    >
      {src ? (
        <img
          src={src}
          alt={name || "Avatar"}
          className="size-full object-cover"
        />
      ) : (
        <span>{initials}</span>
      )}
    </span>
  );
};

// PROFILE ---------------------------------------------------------------------

const ProfileSection = () => {
  const { data: user, isLoading } = useGetMe();
  const updateProfile = useUpdateProfile();
  const uploadAvatar = useUploadAvatar();
  const removeAvatar = useRemoveAvatar();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState("");

  // Seed local state from the server once it arrives / changes.
  useEffect(() => {
    if (user?.name !== undefined) setName(user.name ?? "");
  }, [user?.name]);

  const nameDirty = user ? name.trim() !== (user.name ?? "") : false;

  const saveName = () => {
    if (!nameDirty || !name.trim()) return;
    updateProfile.mutate(
      { name: name.trim() },
      { onError: () => toast.error("Couldn't update your name.") },
    );
  };

  const onFilePicked = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast.error("Avatar must be under 5 MB.");
      return;
    }
    uploadAvatar.mutate(file, {
      onError: (error) => {
        const message =
          isAxiosError(error) && error.response?.data?.message
            ? (error.response.data.message as string)
            : "Couldn't upload that image.";
        toast.error(message);
      },
    });
  };

  if (isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <div className="h-28 animate-pulse rounded-xl bg-muted" />
        <div className="h-40 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">Profile</h2>
        <p className="mt-0.5 text-sm text-fg-muted">
          How you appear to others in calls and shared recordings.
        </p>
      </div>

      {/* Avatar */}
      <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border/50 bg-primary p-4">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploadAvatar.isPending}
          aria-label="Change avatar"
          className="group relative shrink-0 cursor-pointer rounded-full disabled:cursor-wait"
        >
          <Avatar src={user?.avatar} name={user?.name} size={64} />
          <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 group-disabled:opacity-100">
            {uploadAvatar.isPending ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <Upload className="size-5" />
            )}
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">
            {user?.name || "Your name"}
          </p>
          <p className="truncate text-xs text-fg-subtle">{user?.email}</p>
          <p className="mt-1.5 text-xs text-fg-subtle">
            PNG, JPEG, WebP, or GIF. Up to 5 MB.
          </p>
        </div>
        <div className="flex gap-2">
          {user?.avatar && (
            <button
              type="button"
              onClick={() =>
                removeAvatar.mutate(undefined, {
                  onError: () => toast.error("Couldn't remove your avatar."),
                })
              }
              disabled={removeAvatar.isPending}
              className="h-9 cursor-pointer rounded-lg bg-danger/10 px-3 text-sm font-medium text-danger transition-colors hover:bg-danger/15 disabled:opacity-50"
            >
              Remove
            </button>
          )}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadAvatar.isPending}
            className="flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-muted px-3 text-sm font-medium text-foreground transition-opacity hover:opacity-80 disabled:opacity-50"
          >
            {uploadAvatar.isPending ? "Uploading…" : "Upload new"}
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={onFilePicked}
          className="hidden"
        />
      </div>

      {/* Details */}
      <div className="divide-y divide-border/50 rounded-xl border border-border/50 bg-primary">
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Name</p>
            <p className="mt-0.5 text-xs text-fg-subtle">
              Shown on your calls and recordings.
            </p>
          </div>
          <div className="flex gap-2 sm:w-80">
            <input
              type="text"
              value={name}
              maxLength={60}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") saveName();
              }}
              aria-label="Name"
              className="h-9 min-w-0 flex-1 rounded-lg border border-border/50 bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-fg-faint"
            />
            {nameDirty && (
              <button
                type="button"
                onClick={saveName}
                disabled={updateProfile.isPending || !name.trim()}
                className="h-9 cursor-pointer rounded-lg bg-brand px-3.5 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                Save
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Email</p>
            <p className="mt-0.5 text-xs text-fg-subtle">
              Your sign-in email. It can't be changed here.
            </p>
          </div>
          <div className="flex h-9 items-center gap-2 rounded-lg border border-border/50 bg-muted/50 px-3 text-sm text-fg-muted sm:w-80">
            <Lock className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{user?.email}</span>
          </div>
        </div>
      </div>
    </div>
  );
};

// APPEARANCE ------------------------------------------------------------------

/** Fixed light/dark mock so each card shows its theme regardless of the active one. */
const ThemePreview = ({ id }: { id: string }) => {
  if (id === "system") {
    return (
      <div className="relative h-24 overflow-hidden rounded-md border border-border">
        <div className="absolute inset-0 flex">
          <div className="flex-1 bg-white" />
          <div className="flex-1 bg-neutral-900" />
        </div>
        <div className="absolute left-2 top-2 h-1.5 w-8 rounded-full bg-neutral-300" />
        <div className="absolute right-2 top-2 h-1.5 w-8 rounded-full bg-neutral-600" />
        <div className="absolute bottom-2 left-2 size-3 rounded-full bg-brand" />
        <div className="absolute bottom-2 right-2 size-3 rounded-full bg-brand" />
      </div>
    );
  }

  const dark = id === "dark";
  return (
    <div
      className={cn(
        "relative h-24 overflow-hidden rounded-md border",
        dark
          ? "border-neutral-700 bg-neutral-900"
          : "border-neutral-200 bg-white",
      )}
    >
      <div
        className={cn(
          "absolute left-2 top-2 h-1.5 w-10 rounded-full",
          dark ? "bg-neutral-600" : "bg-neutral-300",
        )}
      />
      <div
        className={cn(
          "absolute left-2 top-5 h-1.5 w-6 rounded-full",
          dark ? "bg-neutral-700" : "bg-neutral-200",
        )}
      />
      <div className="absolute bottom-2 left-2 size-3 rounded-full bg-brand" />
    </div>
  );
};

const AppearanceSection = () => {
  const { theme, resolvedTheme, setTheme } = useTheme();

  const activeTheme = theme === "system" ? "system" : resolvedTheme;
  const themeOptions: { id: string; label: string; icon: typeof Sun }[] = [
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
    { id: "system", label: "System", icon: Monitor },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">Appearance</h2>
        <p className="mt-0.5 text-sm text-fg-muted">
          Choose how Openside looks. System follows your device setting.
        </p>
      </div>

      {/* Theme */}
      <div className="rounded-xl border border-border/50 bg-primary p-4">
        <p className="text-sm font-medium text-foreground">Theme</p>
        <div className="mt-3 grid grid-cols-3 gap-3">
          {themeOptions.map(({ id, label, icon: Icon }) => {
            const selected = activeTheme === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTheme(id)}
                aria-pressed={selected}
                className={cn(
                  "flex cursor-pointer flex-col gap-2.5 rounded-lg border bg-background p-2 text-left transition-colors",
                  selected
                    ? "border-brand ring-1 ring-brand"
                    : "border-border/50 hover:border-fg-faint",
                )}
              >
                <ThemePreview id={id} />
                <div className="flex items-center justify-between px-1 pb-0.5">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                    <Icon size={14} />
                    {label}
                  </span>
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
                      selected
                        ? "border-brand bg-brand text-white"
                        : "border-border",
                    )}
                  >
                    {selected && <Check size={11} strokeWidth={3} />}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};

// PLAN & BILLING / SELF-HOST --------------------------------------------------

type SelfHostField = {
  key: keyof SelfHostConfigInput;
  label: string;
  placeholder: string;
  secret?: boolean;
  /** Spans both columns. */
  wide?: boolean;
};

// Grouped by provider so the form reads as two short blocks, not one long grid.
const SELFHOST_GROUPS: {
  title: string;
  /** Where to find these values in the provider's dashboard. */
  hint: string;
  link: { label: string; href: string };
  fields: SelfHostField[];
}[] = [
  {
    title: "LiveKit",
    hint: "Runs your calls. Find these under Settings → API keys in your LiveKit project.",
    link: { label: "Open LiveKit Cloud", href: "https://cloud.livekit.io" },
    fields: [
      {
        key: "livekitUrl",
        label: "Server URL",
        placeholder: "wss://your-app.livekit.cloud",
        wide: true,
      },
      { key: "livekitApiKey", label: "API key", placeholder: "APIxxxxxxxx" },
      {
        key: "livekitApiSecret",
        label: "API secret",
        placeholder: "Your API secret",
        secret: true,
      },
    ],
  },
  {
    title: "Cloudflare R2",
    hint: "Stores your recordings. Create a bucket, then an API token with Object Read & Write.",
    link: {
      label: "Open Cloudflare R2",
      href: "https://dash.cloudflare.com/?to=/:account/r2/overview",
    },
    fields: [
      { key: "r2AccountId", label: "Account ID", placeholder: "1a2b3c4d…" },
      {
        key: "r2Bucket",
        label: "Bucket",
        placeholder: "openside-recordings",
      },
      {
        key: "r2AccessKeyId",
        label: "Access key ID",
        placeholder: "Your access key ID",
      },
      {
        key: "r2SecretAccessKey",
        label: "Secret access key",
        placeholder: "Your secret access key",
        secret: true,
      },
    ],
  },
];

const EMPTY_SELFHOST: SelfHostConfigInput = {
  livekitUrl: "",
  livekitApiKey: "",
  livekitApiSecret: "",
  r2AccountId: "",
  r2AccessKeyId: "",
  r2SecretAccessKey: "",
  r2Bucket: "",
};

const PlanBillingSection = ({
  onOpenSelfHost,
}: {
  onOpenSelfHost: () => void;
}) => {
  const { data: usage, isLoading: usageLoading } = useUsage();

  const checkout = useCreateCheckout();
  const portal = useBillingPortal();

  const plan = usage?.plan ?? "demo";
  const subscribed = usage?.subscribed ?? false;
  // A Pro subscriber recording on their own keys is still on the Pro plan -
  // they can switch back to our servers anytime from Self-host.
  const licensed = usage?.self_host_licensed ?? false;
  const planKey = subscribed ? "pro" : licensed ? "selfhost" : plan;
  const percentUsed =
    usage?.limit && usage.limit > 0
      ? Math.min(100, Math.round((usage.used / usage.limit) * 100))
      : 0;

  const handleUpgrade = () =>
    checkout.mutate("pro", {
      onSuccess: (url) => {
        window.location.href = url;
      },
      onError: () =>
        toast.error("Couldn't start checkout. Try again in a moment."),
    });

  const handlePortal = () =>
    portal.mutate(undefined, {
      onSuccess: (url) => {
        window.open(url, "_blank", "noopener,noreferrer");
      },
      onError: () =>
        toast.error("Couldn't open the billing portal. Try again."),
    });

  // Hold the whole section until the plan is known - otherwise it renders the
  // default "demo" state first and visibly flips to the real plan on load.
  if (usageLoading) {
    return (
      <div className="flex flex-col gap-6">
        <div className="rounded-xl border border-border/50 bg-primary p-4">
          <div className="flex flex-col gap-3">
            <div className="h-6 w-40 animate-pulse rounded bg-muted" />
            <div className="h-4 w-64 animate-pulse rounded bg-muted" />
            <div className="mt-2 h-10 animate-pulse rounded-md bg-muted" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">
          Plan & billing
        </h2>
        <p className="mt-0.5 text-sm text-fg-muted">
          Your plan, usage, and billing.
        </p>
      </div>

      {/* Plan + usage */}
      <div className="rounded-xl border border-border/50 bg-primary p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium text-foreground">Plan</h3>
              <span
                className={cn(
                  "rounded-full px-2.5 py-0.5 text-xs font-medium ring-1",
                  planKey === "pro"
                    ? "bg-success/10 text-success ring-success/30"
                    : planKey === "selfhost"
                      ? "bg-info/10 text-info ring-info/30"
                      : "bg-muted text-fg-muted ring-border",
                )}
              >
                {PLAN_LABELS[planKey]}
              </span>
            </div>
            <p className="mt-0.5 max-w-md text-xs leading-5 text-fg-subtle">
              {PLAN_NOTES[planKey]}
            </p>
          </div>
          <div className="flex gap-2">
            {subscribed ? (
              <button
                type="button"
                onClick={handlePortal}
                disabled={portal.isPending}
                className="h-9 cursor-pointer rounded-lg bg-foreground px-4 text-sm font-medium text-background transition-opacity hover:opacity-85 disabled:opacity-50"
              >
                {portal.isPending ? "Opening…" : "Manage billing"}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleUpgrade}
                disabled={checkout.isPending}
                className="h-9 cursor-pointer rounded-lg bg-brand px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {checkout.isPending ? "Opening…" : "Get managed Pro - $8.99/mo"}
              </button>
            )}
          </div>
        </div>

        {usage && usage.limit !== null ? (
          <div className="mt-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-fg-muted">
                {formatDuration(usage.used)} of {formatDuration(usage.limit)}{" "}
                used
              </span>
              <span
                className={cn(
                  "font-medium",
                  usage.exhausted
                    ? "text-danger"
                    : usage.warning
                      ? "text-warning"
                      : "text-fg-muted",
                )}
              >
                {formatDuration(usage.remaining ?? 0)} left
              </span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-background">
              <div
                className={cn(
                  "h-full rounded-full transition-all",
                  usage.exhausted
                    ? "bg-danger"
                    : usage.warning
                      ? "bg-warning"
                      : "bg-foreground",
                )}
                style={{ width: `${percentUsed}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-fg-subtle">
              {usage.resets_at
                ? `Resets on ${new Date(usage.resets_at).toLocaleDateString()}.`
                : "This managed credit does not reset. Pro includes 20 hours per month. Self-host includes unlimited recording with your own keys."}
            </p>
          </div>
        ) : null}
      </div>

      {/* Where recordings run - the switch itself lives in Self-host. */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/50 bg-primary p-4">
        <div>
          <h3 className="text-sm font-medium text-foreground">
            {plan === "selfhost"
              ? "Your LiveKit and R2 keys are active."
              : "Want to use your own LiveKit and R2 keys?"}
          </h3>
          <p className="mt-0.5 max-w-md text-xs leading-5 text-fg-subtle">
            {plan === "selfhost"
              ? "Calls and recordings run on your LiveKit and R2. Switch back to Openside cloud anytime."
              : hasSelfHostAccess(usage)
                ? "Self-host is included. Connect your keys for unlimited recording."
                : "Pay $14.99 once for all paid tools and unlimited recording on your own LiveKit and R2."}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSelfHost}
          className={cn(
            "h-9 cursor-pointer rounded-lg px-4 text-sm font-medium transition-opacity",
            plan === "selfhost"
              ? "bg-muted text-foreground hover:opacity-80"
              : "bg-brand text-white hover:opacity-90",
          )}
        >
          {plan === "selfhost" ? "Manage" : "Set up"}
        </button>
      </div>
    </div>
  );
};

// SELF-HOST -------------------------------------------------------------------

/** Optional Groq key: transcribes (Whisper, in the editor) recordings made on
 *  the user's own servers - their key, their bill. */
const GroqKeyCard = ({ saved }: { saved: string | null }) => {
  const setKey = useSetGroqKey();
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState(false);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setKey.mutate(value, {
      onSuccess: () => {
        toast.success("Groq key saved - transcripts will use it.");
        setValue("");
        setEditing(false);
      },
      onError: (error) =>
        toast.error(
          isAxiosError(error) && error.response?.data?.message
            ? (error.response.data.message as string)
            : "Failed to save the Groq key.",
          8000,
        ),
    });
  };

  return (
    <div className="rounded-xl border border-border/50 bg-primary p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground">
            Transcription (optional)
          </h3>
          <p className="mt-0.5 max-w-md text-xs leading-5 text-fg-subtle">
            Add your Groq API key for AI transcripts and captions on recordings made with your own keys. Groq may charge for usage.
          </p>
        </div>
        <a
          href="https://console.groq.com/keys"
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-muted px-2.5 text-xs font-medium text-foreground transition-opacity hover:opacity-80"
        >
          Open Groq
          <ArrowUpRight size={13} />
        </a>
      </div>
      {saved && !editing ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <span className="font-mono text-sm text-foreground">{saved}</span>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="h-8 cursor-pointer rounded-lg bg-muted px-3 text-xs font-medium text-foreground transition-opacity hover:opacity-80"
          >
            Replace
          </button>
          <button
            type="button"
            onClick={() =>
              setKey.mutate(null, {
                onSuccess: () => toast.success("Groq key removed."),
                onError: () => toast.error("Couldn't remove the key."),
              })
            }
            disabled={setKey.isPending}
            className="h-8 cursor-pointer rounded-lg bg-danger/10 px-3 text-xs font-medium text-danger transition-colors hover:bg-danger/15 disabled:opacity-50"
          >
            Remove
          </button>
        </div>
      ) : (
        <form onSubmit={save} className="mt-4 flex flex-wrap gap-2">
          <input
            type="password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="Groq API key (gsk_…)"
            required
            autoComplete="off"
            spellCheck={false}
            className="h-9 min-w-0 flex-1 rounded-lg border border-border/50 bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-fg-faint focus:border-fg-faint"
          />
          <button
            type="submit"
            disabled={setKey.isPending}
            className="h-9 cursor-pointer rounded-lg bg-brand px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {setKey.isPending ? "Checking…" : "Save key"}
          </button>
          {saved && (
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setValue("");
              }}
              className="h-9 cursor-pointer rounded-lg bg-muted px-4 text-sm font-medium text-foreground transition-opacity hover:opacity-80"
            >
              Cancel
            </button>
          )}
        </form>
      )}
    </div>
  );
};

const SelfHostSection = () => {
  const { data: usage, isLoading: usageLoading } = useUsage();
  const { data: selfHost, isLoading: selfHostLoading } = useSelfHostConfig();

  const saveSelfHost = useSaveSelfHostConfig();
  const toggleSelfHost = useToggleSelfHost();
  const checkout = useCreateCheckout();
  const canSelfHost = hasSelfHostAccess(usage);

  const handleBuyLicense = () =>
    checkout.mutate("selfhost", {
      onSuccess: (url) => {
        window.location.href = url;
      },
      onError: () =>
        toast.error("Couldn't start checkout. Try again in a moment."),
    });
  const deleteSelfHost = useDeleteSelfHostConfig();

  const [form, setForm] = useState<SelfHostConfigInput>(EMPTY_SELFHOST);
  const [showForm, setShowForm] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const subscribed = usage?.subscribed ?? false;
  const cloudLabel = subscribed
    ? "Openside cloud (Pro)"
    : "Openside cloud (Demo)";

  const handleSaveSelfHost = (event: FormEvent) => {
    event.preventDefault();
    saveSelfHost.mutate(form, {
      onSuccess: () => {
        toast.success(
          "Keys saved. New recordings will upload to your R2 bucket.",
        );
        setForm(EMPTY_SELFHOST);
        setShowForm(false);
      },
      onError: (error) => {
        const message =
          isAxiosError(error) && error.response?.data?.message
            ? (error.response.data.message as string)
            : "Failed to save keys.";
        toast.error(message, 8000);
      },
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-base font-semibold text-foreground">Self-host</h2>
        <p className="mt-0.5 text-sm text-fg-muted">
          We run the app, database and processing workers on openside.pro.
          Connect LiveKit for calls and Cloudflare R2 for storage. You pay those
          providers directly. Self-host includes all Pro tools without a subscription.
          {subscribed && " Your active Pro plan already includes Self-host."}
        </p>
      </div>

      {selfHostLoading || usageLoading ? (
        <div className="h-24 animate-pulse rounded-xl bg-muted" />
      ) : !usage ? (
        <p>Could not load your plan. Refresh to try again.</p>
      ) : !canSelfHost ? (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/50 bg-primary p-4">
          <div>
            <h3 className="text-sm font-medium text-foreground">
              Self-host license
            </h3>
            <p className="mt-0.5 max-w-md text-xs leading-5 text-fg-subtle">
              Pay once for unlimited recording with your own keys.
            </p>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-sm text-fg-subtle line-through">
                $39.99
              </span>
              <span className="text-lg font-semibold text-foreground">
                $14.99
              </span>
              <span className="text-xs text-fg-subtle">one-time</span>
            </div>
            <p className="mt-2 max-w-md text-xs leading-5 text-fg-muted">
              <strong>Before you purchase</strong> {selfHostNotice}
            </p>
          </div>
          <button
            type="button"
            onClick={handleBuyLicense}
            disabled={checkout.isPending}
            className="h-9 cursor-pointer rounded-lg bg-brand px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {checkout.isPending ? "Opening…" : "Buy self-host license"}
          </button>
        </div>
      ) : null}
      {usage && !selfHostLoading && (canSelfHost || selfHost) && (
        <>
          {/* Upload target switch - only meaningful once keys are saved. */}
          {canSelfHost && selfHost && (
            <div className="flex items-start justify-between gap-4 rounded-xl border border-border/50 bg-primary p-4">
              <div>
                <h3 className="text-sm font-medium text-foreground">
                  Use my LiveKit and R2 keys
                </h3>
                <p className="mt-0.5 max-w-md text-xs leading-5 text-fg-subtle">
                  {selfHost.enabled
                    ? "New calls and recordings run on your LiveKit and upload to your R2 bucket."
                    : `New calls and recordings run on ${cloudLabel}.`}{" "}
                  Existing recordings stay where they were made and keep
                  playing.
                </p>
              </div>
              <Switch
                checked={selfHost.enabled}
                onChange={(enabled) =>
                  toggleSelfHost.mutate(enabled, {
                    onSuccess: () =>
                      toast.success(
                        enabled
                          ? "New recordings will upload to your R2 bucket."
                          : `New recordings will upload to ${cloudLabel}.`,
                      ),
                    onError: () =>
                      toast.error("Couldn't update self-host settings."),
                  })
                }
                disabled={toggleSelfHost.isPending}
                label="Use my LiveKit and R2 keys"
              />
            </div>
          )}

          <div className="rounded-xl border border-border/50 bg-primary p-4">
            <h3 className="text-sm font-medium text-foreground">Your keys</h3>
            <p className="mt-0.5 max-w-md text-xs leading-5 text-fg-subtle">
              Keys are validated on save and stored encrypted; they're never
              shown again.
            </p>

            {selfHost && (!canSelfHost || !showForm) ? (
              <div className="mt-4 flex flex-col gap-3">
                <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                  <div className="flex justify-between gap-2 sm:block">
                    <dt className="text-fg-subtle">LiveKit URL</dt>
                    <dd className="truncate font-mono text-foreground">
                      {selfHost.livekitUrl}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 sm:block">
                    <dt className="text-fg-subtle">LiveKit API key</dt>
                    <dd className="font-mono text-foreground">
                      {selfHost.livekitApiKey}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 sm:block">
                    <dt className="text-fg-subtle">R2 bucket</dt>
                    <dd className="truncate font-mono text-foreground">
                      {selfHost.r2Bucket}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2 sm:block">
                    <dt className="text-fg-subtle">R2 access key</dt>
                    <dd className="font-mono text-foreground">
                      {selfHost.r2AccessKeyId}
                    </dd>
                  </div>
                </dl>

                {confirmRemove ? (
                  <div className="flex flex-col gap-2 rounded-lg bg-danger/10 p-3">
                    <p className="text-xs leading-5 text-danger">
                      Recordings stored in your R2 bucket won't be playable here
                      anymore, and new recordings will go to {cloudLabel}.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          deleteSelfHost.mutate(undefined, {
                            onSuccess: () => {
                              setConfirmRemove(false);
                              toast.success("Self-host keys removed.");
                            },
                            onError: () =>
                              toast.error("Couldn't remove self-host keys."),
                          })
                        }
                        disabled={deleteSelfHost.isPending}
                        className="h-8 cursor-pointer rounded-lg bg-danger px-3 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {deleteSelfHost.isPending ? "Removing…" : "Remove keys"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRemove(false)}
                        className="h-8 cursor-pointer rounded-lg bg-muted px-3 text-xs font-medium text-foreground transition-opacity hover:opacity-80"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!canSelfHost}
                      onClick={() => setShowForm(true)}
                      className="h-8 cursor-pointer rounded-lg bg-muted px-3 text-xs font-medium text-foreground transition-opacity hover:opacity-80"
                    >
                      Replace keys
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRemove(true)}
                      className="h-8 cursor-pointer rounded-lg bg-danger/10 px-3 text-xs font-medium text-danger transition-colors hover:bg-danger/15"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <form
                onSubmit={handleSaveSelfHost}
                className="mt-5 flex flex-col gap-4"
              >
                {SELFHOST_GROUPS.map(({ title, hint, link, fields }) => (
                  <div
                    key={title}
                    className="flex flex-col gap-4 rounded-lg border border-border/50 bg-background/40 p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-foreground">
                          {title}
                        </p>
                        <p className="mt-0.5 text-xs leading-5 text-fg-subtle">
                          {hint}
                        </p>
                      </div>
                      <a
                        href={link.href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-muted px-2.5 text-xs font-medium text-foreground transition-opacity hover:opacity-80"
                      >
                        {link.label}
                        <ArrowUpRight size={13} />
                      </a>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {fields.map(
                        ({ key, label, placeholder, secret, wide }) => (
                          <label
                            key={key}
                            className={cn(
                              "flex flex-col gap-1.5",
                              wide && "sm:col-span-2",
                            )}
                          >
                            <span className="text-xs font-medium text-fg-muted">
                              {label}
                            </span>
                            <input
                              type={secret ? "password" : "text"}
                              value={form[key]}
                              onChange={(event) =>
                                setForm((prev) => ({
                                  ...prev,
                                  [key]: event.target.value,
                                }))
                              }
                              placeholder={placeholder}
                              required
                              autoComplete="off"
                              spellCheck={false}
                              className="h-9 rounded-lg border border-border/50 bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-fg-faint focus:border-fg-faint"
                            />
                          </label>
                        ),
                      )}
                    </div>
                  </div>
                ))}
                <div className="flex flex-col gap-3 pt-1">
                  {subscribed && !selfHost && (
                    <p className="text-xs leading-5 text-fg-subtle">
                      Saving switches new calls and recordings to your LiveKit and R2 accounts. You can switch back to managed recording anytime.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={saveSelfHost.isPending}
                      className="h-9 cursor-pointer rounded-lg bg-brand px-4 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {saveSelfHost.isPending
                        ? "Validating keys…"
                        : "Validate & save"}
                    </button>
                    {selfHost && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowForm(false);
                          setForm(EMPTY_SELFHOST);
                        }}
                        className="h-9 cursor-pointer rounded-lg bg-muted px-4 text-sm font-medium text-foreground transition-opacity hover:opacity-80"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              </form>
            )}
          </div>

          {canSelfHost && selfHost && <GroqKeyCard saved={selfHost.groqApiKey} />}
        </>
      )}
    </div>
  );
};

// RECORDING -------------------------------------------------------------------

// PAGE ------------------------------------------------------------------------

const DashboardSettingsPage = () => {
  // `?section=billing` deep-links straight to a section (e.g. from the pricing modal).
  const [searchParams] = useSearchParams();
  const requestedSection = searchParams.get("section");
  const [section, setSection] = useState<SectionId>("profile");

  useEffect(() => {
    if (SECTIONS.some(({ id }) => id === requestedSection)) {
      setSection(requestedSection as SectionId);
    }
  }, [requestedSection]);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 pt-6 md:pt-8">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Settings</h1>
        <p className="text-sm text-fg-muted">
          Manage your profile, plan, and recording preferences.
        </p>
      </div>

      <div className="flex flex-col gap-6 md:flex-row">
        {/* Section nav */}
        <nav className="flex shrink-0 gap-1 overflow-x-auto md:w-48 md:flex-col">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={cn(
                "flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors",
                section === id
                  ? "bg-muted text-foreground"
                  : "text-fg-muted hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon className="size-4" />
              {label}
            </button>
          ))}
        </nav>

        {/* Section content */}
        <div className="min-w-0 flex-1">
          {section === "profile" && <ProfileSection />}
          {section === "appearance" && <AppearanceSection />}
          {section === "billing" && (
            <PlanBillingSection onOpenSelfHost={() => setSection("selfhost")} />
          )}
          {section === "selfhost" && <SelfHostSection />}
          {section === "recording" && (
            <div className="flex flex-col gap-6">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Recording
                </h2>
                <p className="mt-0.5 text-sm text-fg-muted">
                  How your recordings are captured. Applies to calls you host.
                </p>
              </div>
              <RecordingSettings />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DashboardSettingsPage;
