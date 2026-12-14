import { useState, type ElementType, type ReactNode } from "react";
import { ArrowUpRight, Check, Globe, Heart, Play } from "lucide-react";
import { releases, releasesUrl } from "./releases";
import { FaDiscord, FaGithub, FaLinkedin } from "react-icons/fa";
import { FaXTwitter } from "react-icons/fa6";

import {
  PricingCTA,
  StartRecordingCTA,
} from "@/components/landing/LandingAuthCTA";
import { selfHostSubtitle } from "@/lib/paidFeatures";
import { useOpenAuth } from "@/components/landing/MarketingLayout";
import { featureDemos } from "@/components/landing/FeatureDemos";
import HowItWorksDiagram from "@/components/landing/HowItWorksDiagram";
import JsonLd from "@/components/landing/JsonLd";
import {
  discordInviteUrl,
  faqs as defaultFaqs,
  features,
  pricingPlans,
  recordingPoints,
  selfHostPoints,
  sponsorUrl,
  sponsors,
  testimonials,
  useCases,
} from "@/components/landing/content";

// The two hero buttons: start recording (auth-aware) and star on GitHub.
/** `animated` plays the hero entrance; only the home page uses it. */
export const HeroCTAs = ({ animated = false }: { animated?: boolean }) => {
  const openAuth = useOpenAuth();

  return (
    <div
      className={`mt-3 flex flex-wrap items-center gap-3 ${
        animated ? "hero-rise [--i:3]" : ""
      }`}
    >
      <StartRecordingCTA
        onOpenAuth={openAuth}
        className="flex select-none items-center gap-2 rounded-lg bg-white px-4.5 py-2.5 text-[0.9375rem] font-semibold text-[#131313] transition-colors hover:bg-white/90 cursor-pointer disabled:cursor-not-allowed disabled:opacity-70"
      />
      <a
        href={discordInviteUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="flex select-none cursor-pointer items-center gap-2 rounded-lg bg-[#131313] px-4.5 py-2.5 text-[0.9375rem] font-semibold text-white transition-colors hover:bg-[#131313]/90"
      >
        <FaDiscord className="size-4" />
        Join community
      </a>
    </div>
  );
};

// Hero band content for the inner marketing pages. Static: only the home
// page hero animates in.
export const PageHero = ({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) => (
  <section className="relative z-10 mx-auto flex w-full max-w-5xl flex-col items-start gap-3 pt-6 pb-20 text-left sm:pt-10 sm:pb-24">
    <span className="inline-flex select-none items-center rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white/90 sm:text-sm">
      {eyebrow}
    </span>
    <h1 className="font-bricolage max-w-3xl text-3xl font-semibold leading-[1.2] text-white sm:text-[2.5rem]">
      {title}
    </h1>
    <p className="-mt-1 max-w-xl text-sm font-normal text-white/80 sm:text-base">
      {description}
    </p>
    <HeroCTAs />
  </section>
);

export const SectionHeading = ({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description?: string;
}) => (
  <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div className="max-w-xl">
      <p className="text-sm font-medium text-foreground/60">{eyebrow}</p>
      <h2 className="font-bricolage mt-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
        {title}
      </h2>
      {description && (
        <p className="mt-3 text-base leading-7 text-foreground/70">
          {description}
        </p>
      )}
    </div>
  </div>
);

export const Section = ({
  id,
  children,
}: {
  id?: string;
  children: ReactNode;
}) => (
  <section id={id} className="bg-background px-4 py-20 sm:px-6">
    <div className="mx-auto max-w-5xl">{children}</div>
  </section>
);

export const FeaturesGrid = () => (
  <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2">
    {features.map(({ icon: Icon, title, description }) => {
      const Demo = featureDemos[title];
      return (
        <article
          key={title}
          className="flex flex-col rounded-2xl bg-foreground/[0.045] p-6"
        >
          <div className="flex size-11 items-center justify-center rounded-xl bg-(--landing-brand-tint)/45 text-(--landing-brand-text)">
            <Icon className="size-5" />
          </div>
          <h3 className="font-bricolage mt-5 text-lg font-semibold tracking-tight text-foreground">
            {title}
          </h3>
          <p className="mt-2 text-sm leading-6 text-foreground/65">
            {description}
          </p>
          <div className="relative mt-6 flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl bg-[url('/img/landing/feature-bg.jpg')] bg-cover bg-center px-5 sm:aspect-[16/10]">
            {Demo && <Demo />}
          </div>
        </article>
      );
    })}
  </div>
);

const LAUNCH_VIDEO_ID = "xp9F5rpJzG4";

// Thumbnail facade: the YouTube iframe (and its ~1MB of JS) only loads on click.
const LaunchVideo = () => {
  const [playing, setPlaying] = useState(false);

  return (
    <div className="relative mt-10 aspect-video h-full w-full overflow-hidden rounded-2xl bg-[#131313] shadow-[0_0_12px_rgba(0,0,0,0.18),0_0_45px_rgba(0,0,0,0.08)]">
      {playing ? (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${LAUNCH_VIDEO_ID}?autoplay=1&rel=0`}
          title="Openside launch video"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          className="absolute inset-0 size-full"
        />
      ) : (
        <button
          type="button"
          onClick={() => setPlaying(true)}
          aria-label="Play the Openside launch video"
          className="group absolute inset-0 size-full cursor-pointer"
        >
          <img
            src={`https://i.ytimg.com/vi/${LAUNCH_VIDEO_ID}/maxresdefault.jpg`}
            alt=""
            loading="lazy"
            className="size-full scale-[1.02] object-cover"
          />
          <span className="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors group-hover:bg-black/30">
            <span className="flex size-16 items-center justify-center rounded-full bg-white text-[#131313] shadow-lg transition-transform group-hover:scale-105 sm:size-20">
              <Play className="ml-1 size-7 fill-current sm:size-8" />
            </span>
          </span>
        </button>
      )}
    </div>
  );
};

export const LaunchVideoSection = () => (
  <Section id="launch-video">
    <SectionHeading
      eyebrow="Launch video"
      title="Meet Openside."
      description="The story behind Openside and why we built an open-source way to record from the browser."
    />
    <LaunchVideo />
  </Section>
);

export const FeaturesSection = () => (
  <Section id="features">
    <SectionHeading
      eyebrow="Features"
      title="Record, download, and share in one place."
      description="From capture to sharing, Openside handles the whole workflow so you can focus on the recording itself."
    />
    <FeaturesGrid />
  </Section>
);

export const UseCasesSection = () => (
  <Section id="use-cases">
    <SectionHeading
      eyebrow="Use cases"
      title="Built for how you actually work."
      description="From solo creators to whole teams, here is what people record with Openside."
    />
    <ul className="mt-10 flex flex-wrap justify-center gap-2.5">
      {useCases.map(({ icon: Icon, title }) => (
        <li
          key={title}
          className="flex items-center gap-2.5 rounded-xl bg-foreground/[0.045] py-2 pr-4 pl-2 text-[0.9375rem] font-medium text-foreground/85"
        >
          <span className="flex size-8 items-center justify-center rounded-lg bg-(--landing-brand-tint)/45 text-(--landing-brand-text)">
            <Icon className="size-4" />
          </span>
          {title}
        </li>
      ))}
    </ul>
  </Section>
);

const PointsCard = ({
  title,
  subtitle,
  points,
}: {
  title: string;
  subtitle: string;
  points: { icon: ElementType; title: string; description: string }[];
}) => (
  <div className="rounded-2xl bg-foreground/[0.045] p-6 sm:p-8">
    <h3 className="font-bricolage text-lg font-semibold tracking-tight text-foreground">
      {title}
    </h3>
    <p className="mt-1 text-sm leading-6 text-foreground/60">{subtitle}</p>
    <ul className="mt-6 space-y-6">
      {points.map(({ icon: Icon, title, description }) => (
        <li key={title} className="flex gap-4">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-(--landing-brand-tint)/45 text-(--landing-brand-text)">
            <Icon className="size-5" />
          </div>
          <div>
            <h4 className="font-bricolage text-base font-medium text-foreground">
              {title}
            </h4>
            <p className="mt-1 text-sm leading-6 text-foreground/65">
              {description}
            </p>
          </div>
        </li>
      ))}
    </ul>
  </div>
);

export const PrivacySection = () => (
  <Section id="privacy">
    <SectionHeading
      eyebrow="Privacy"
      title="Your recordings stay yours."
      description="Two things matter here: keeping your recordings safe, and letting you run the whole thing yourself. Here is how each works."
    />
    <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-2">
      <PointsCard
        title="Your recordings"
        subtitle="From the moment you hit record to the moment you share."
        points={recordingPoints}
      />
      <PointsCard
        title="Self-hosting and keys"
        subtitle="We run the app. You choose where calls run and recordings are stored."
        points={selfHostPoints}
      />
    </div>
  </Section>
);

export const HowItWorksSection = () => (
  <Section id="how-it-works">
    <SectionHeading
      eyebrow="How it works"
      title="Recorded locally, not over the internet."
      description="Most tools record the call stream, so quality depends on everyone's connection. Openside records each person locally, so it doesn't."
    />
    <div className="mt-10 overflow-x-auto">
      <HowItWorksDiagram />
    </div>
  </Section>
);

const initials = (name: string) =>
  name
    .split(" ")
    .map((part) => part[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

type Sponsor = (typeof sponsors)[number];

const socialLinks = [
  { key: "website", label: "their website", icon: Globe },
  { key: "x", label: "X", icon: FaXTwitter },
  { key: "github", label: "GitHub", icon: FaGithub },
  { key: "linkedin", label: "LinkedIn", icon: FaLinkedin },
] as const;

const formatAmount = ({ amount, interval }: Sponsor) =>
  interval === "month" ? `$${amount} / month` : `$${amount} one-time`;

const SponsorAvatar = ({
  sponsor,
  className,
}: {
  sponsor: Sponsor;
  className: string;
}) =>
  sponsor.avatar ? (
    <img
      src={sponsor.avatar}
      alt=""
      className={`shrink-0 rounded-full object-cover ${className}`}
    />
  ) : (
    <div
      className={`flex shrink-0 items-center justify-center rounded-full bg-(--landing-brand-tint)/45 font-medium text-(--landing-brand-text) ${className}`}
    >
      {initials(sponsor.name)}
    </div>
  );

const sponsorAmounts = [5, 10, 25, 50, 100];

// Pick an amount and frequency, then finish on GitHub Sponsors.
const SponsorPicker = () => {
  const [interval, setFrequency] = useState<"month" | "once">("month");
  const [amount, setAmount] = useState(25);

  const checkoutUrl = `${sponsorUrl}/sponsorships?${new URLSearchParams({
    amount: String(amount),
    frequency: interval === "month" ? "recurring" : "one-time",
  })}`;

  return (
    <div className="mt-12 grid grid-cols-1 gap-8 md:grid-cols-[1fr_minmax(0,22rem)] md:items-start md:gap-12">
      <div>
        <div className="flex size-11 items-center justify-center rounded-xl bg-(--landing-brand-tint)/45">
          <Heart className="size-5 fill-[#db61a2] text-[#db61a2]" />
        </div>
        <h3 className="font-bricolage mt-5 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          Support Openside
        </h3>
        <p className="mt-2 max-w-md text-sm leading-6 text-foreground/65">
          Openside is built in the open. Sponsoring keeps it moving, and puts
          you up there with everyone else.
        </p>
      </div>

      <div className="rounded-xl border border-border bg-background p-5">
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-(--landing-chip) p-1">
          {(
            [
              ["month", "Monthly"],
              ["once", "One-time"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setFrequency(value)}
              aria-pressed={interval === value}
              className={`cursor-pointer rounded-md py-2 text-sm font-medium transition-colors ${
                interval === value
                  ? "bg-background text-foreground shadow-sm"
                  : "text-foreground/60 hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mt-4 grid grid-cols-5 gap-2">
          {sponsorAmounts.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setAmount(value)}
              aria-pressed={amount === value}
              className={`cursor-pointer rounded-lg border py-2.5 text-sm font-semibold transition-colors ${
                amount === value
                  ? "border-(--landing-brand-text) bg-(--landing-brand-text)/[0.08] text-(--landing-brand-text)"
                  : "border-border text-foreground/70 hover:border-(--landing-brand-text)/40 hover:text-foreground"
              }`}
            >
              ${value}
            </button>
          ))}
        </div>

        <a
          href={checkoutUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-5 flex w-full select-none items-center justify-center gap-2 rounded-lg bg-foreground px-4 py-2.5 text-sm font-medium text-background transition-colors hover:bg-foreground/90"
        >
          <Heart className="size-4 fill-[#db61a2] text-[#db61a2]" />
          Sponsor ${amount}
          {interval === "month" ? " / month" : " once"}
        </a>
        <p className="mt-3 text-center text-xs text-foreground/50">
          Secure checkout on GitHub Sponsors. Any amount works there too.
        </p>
      </div>
    </div>
  );
};

// Starting height of each column for the greedy fallback (tops are aligned).
const TESTIMONIAL_OFFSETS: Record<number, number[]> = {
  1: [0],
  2: [0, 0],
  3: [0, 0, 0],
};

/** Rough rendered height of a card: padding + caption + wrapped quote lines. */
const estimateTestimonialHeight = (quote: string, columns: number) => {
  const charsPerLine = columns === 3 ? 38 : 52;
  const lines = quote
    .split("\n")
    .reduce(
      (sum, part) => sum + Math.max(1, Math.ceil(part.length / charsPerLine)),
      0,
    );
  return 48 + 60 + lines * 28 + 16; // padding, caption, text, gap
};

// Hand-balanced desktop layout (by handle): strongest posts on the top row,
// column ends roughly level. Unlisted handles fall back to greedy.
const DESKTOP_TESTIMONIAL_COLUMNS = [
  ["AbhinavXJ", "grimcodes", "SakshiSugandhi", "rutu_3", "whysooharsh"],
  [
    "random_noob33",
    "manishkumar_dev",
    "SaidAitmbarek",
    "101xanshu",
    "maheshn_dev",
  ],
  ["AlokPandey37305", "Haster18_", "NyamaStay", "mrterrycarson"],
];

const testimonialColumns = (count: number) => {
  if (count === 3) {
    const byHandle = new Map(testimonials.map((t) => [t.handle, t]));
    const placed = DESKTOP_TESTIMONIAL_COLUMNS.map((handles) =>
      handles.flatMap((h) => byHandle.get(h) ?? []),
    );
    const listed = new Set(DESKTOP_TESTIMONIAL_COLUMNS.flat());
    const extra = testimonials.filter((t) => !listed.has(t.handle));
    extra.forEach((t, i) => placed[i % 3].push(t));
    return placed;
  }
  const heights = [...TESTIMONIAL_OFFSETS[count]];
  const columns: (typeof testimonials)[number][][] = heights.map(() => []);
  for (const t of testimonials) {
    const col = heights.indexOf(Math.min(...heights));
    columns[col].push(t);
    heights[col] += estimateTestimonialHeight(t.quote, count);
  }
  return columns;
};

export const WhatsNewSection = () => (
  <Section id="whats-new">
    <div className="flex flex-col items-start justify-between gap-4 md:flex-row">
      <div className="md:sticky md:top-12 md:w-1/3">
        <h2 className="font-bricolage text-3xl font-semibold tracking-tight sm:text-4xl">
          What’s new in Openside
        </h2>
        <a
          href={releasesUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-(--landing-brand-text) hover:underline"
        >
          View all releases <ArrowUpRight className="size-4" />
        </a>
      </div>
      <ol className="mt-5 ml-1.5 md:mt-0 md:w-3/5">
        {releases.map(({ version, date, label, title, summary }, index) => (
          <li
            key={version}
            className="relative border-l border-border pb-10 pl-6 last:border-transparent last:pb-0 sm:pl-9"
          >
            <span
              className={`absolute top-1.5 -left-1.5 size-3 rounded-full ring-4 ring-background ${index === 0 ? "bg-[#F26625]" : "bg-foreground/30"}`}
            />
            <div className="flex items-center gap-2 text-sm">
              <span className="font-semibold">{version}</span>
              {index === 0 && (
                <span className="rounded-full bg-(--landing-brand-tint)/45 px-2 py-0.5 text-xs font-medium text-(--landing-brand-text)">
                  Latest
                </span>
              )}
              <time
                dateTime={date}
                className="ml-auto text-xs text-foreground/65"
              >
                {label}
              </time>
            </div>
            <h3 className="font-bricolage mt-3 text-xl font-semibold">
              {title}
            </h3>
            <p className="mt-1 text-sm leading-6 text-foreground/70">
              {summary}
            </p>
            <a
              href={`${releasesUrl}/tag/${version}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Release notes for ${version}`}
              className="mt-3 inline-flex items-center gap-1 text-sm font-medium hover:underline"
            >
              Release notes <ArrowUpRight className="size-4" />
            </a>
          </li>
        ))}
      </ol>
    </div>
  </Section>
);

export const TestimonialsSection = () => (
  <Section id="testimonials">
    <SectionHeading
      eyebrow="From the timeline"
      title="What people are saying."
      description="A few words from around the internet."
    />
    {/* Masonry columns: each card goes to the currently shortest column, so
        the list order still reads top first and the column ends stay balanced
        (CSS columns would fill each column top to bottom instead). */}
    {(
      [
        [1, "flex sm:hidden"],
        [2, "hidden sm:flex lg:hidden"],
        [3, "hidden lg:flex"],
      ] as const
    ).map(([count, visibility]) => (
      <div key={count} className={`mt-10 gap-4 ${visibility}`}>
        {Array.from({ length: count }, (_, col) => (
          <div key={col} className="flex min-w-0 flex-1 flex-col gap-4">
            {testimonialColumns(count)[col].map((t) => (
              <figure
                key={t.url}
                className="flex grow flex-col rounded-2xl bg-foreground/[0.045] p-6"
              >
                <blockquote className="whitespace-pre-line text-[0.9375rem] leading-7 text-foreground/80">
                  “{t.quote}”
                </blockquote>
                <figcaption className="mt-auto flex items-center gap-3 pt-5">
                  <img
                    src={t.avatar}
                    alt=""
                    loading="lazy"
                    className="size-10 shrink-0 rounded-full bg-white object-cover"
                  />
                  <div className="min-w-0">
                    <p className="font-bricolage truncate text-sm font-semibold text-foreground">
                      {t.name}
                    </p>
                    <p className="truncate text-xs text-foreground/50">
                      @{t.handle}
                    </p>
                  </div>
                  <a
                    href={t.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`View ${t.name}'s post on X`}
                    className="ml-auto flex size-8 items-center justify-center rounded-md text-foreground/50 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                  >
                    <FaXTwitter className="size-4" />
                  </a>
                </figcaption>
              </figure>
            ))}
          </div>
        ))}
      </div>
    ))}
  </Section>
);

export const SponsorsSection = () => (
  <Section id="sponsors">
    <SectionHeading
      eyebrow="Sponsors"
      title="Backed by people who love open source."
      description="Openside stays open source thanks to the people and companies who support its development."
    />

    {sponsors.length > 0 ? (
      <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {sponsors.map((sponsor) => (
          <figure
            key={sponsor.name}
            className="flex flex-col rounded-2xl bg-foreground/[0.045] p-6"
          >
            <figcaption className="flex items-center gap-4">
              <div className="relative shrink-0">
                <SponsorAvatar
                  sponsor={sponsor}
                  className="size-12 text-base"
                />
                <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-background ring-1 ring-border">
                  <Heart className="size-3 fill-[#db61a2] text-[#db61a2]" />
                </span>
              </div>
              <div className="min-w-0">
                <p className="font-bricolage truncate text-base font-semibold text-foreground">
                  {sponsor.name}
                </p>
                <p className="text-sm text-foreground/60">
                  {formatAmount(sponsor)}
                </p>
              </div>
            </figcaption>
            {sponsor.message && (
              <blockquote className="mt-5 text-[0.9375rem] leading-7 text-foreground/75">
                “{sponsor.message}”
              </blockquote>
            )}
            <div className="mt-auto flex items-center justify-between gap-3 pt-5">
              <p className="text-xs text-foreground/45">
                {sponsor.interval === "month"
                  ? `Sponsoring since ${sponsor.since}`
                  : `Sponsored in ${sponsor.since}`}
              </p>
              {sponsor.socials && (
                <div className="flex items-center gap-1">
                  {socialLinks.map(({ key, label, icon: Icon }) => {
                    const url = sponsor.socials?.[key];
                    return (
                      url && (
                        <a
                          key={key}
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`${sponsor.name} on ${label}`}
                          className="flex size-7 items-center justify-center rounded-md text-foreground/50 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                        >
                          <Icon className="size-3.5" />
                        </a>
                      )
                    );
                  })}
                </div>
              )}
            </div>
          </figure>
        ))}
      </div>
    ) : (
      <div className="mt-10 flex flex-col items-center rounded-2xl border border-dashed border-foreground/20 px-6 py-14 text-center">
        <div className="flex size-11 items-center justify-center rounded-xl bg-(--landing-brand-tint)/45">
          <Heart className="size-5 fill-[#db61a2] text-[#db61a2]" />
        </div>
        <h3 className="font-bricolage mt-5 text-lg font-semibold tracking-tight text-foreground">
          No sponsors yet
        </h3>
        <p className="mt-2 max-w-sm text-sm leading-6 text-foreground/65">
          Be the first to back Openside. Your name, message, and links will show
          up right here.
        </p>
      </div>
    )}

    <SponsorPicker />
  </Section>
);

export const PricingCards = () => {
  const openAuth = useOpenAuth();

  return (
    <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-3">
      {pricingPlans.map((plan) => (
        <div
          key={plan.name}
          className={`flex flex-col rounded-2xl border p-6 text-foreground ${
            plan.featured
              ? "border-(--landing-brand-tint) bg-(--landing-brand-soft) shadow-[0_12px_34px_rgba(0,65,170,0.14)] ring-1 ring-(--landing-brand-tint)"
              : "border-transparent bg-foreground/[0.045]"
          }`}
        >
          <div className="flex items-center justify-between">
            <h3 className="font-bricolage text-lg font-semibold tracking-tight">
              {plan.name}
            </h3>
            {(plan.featured || ("badge" in plan && plan.badge)) && (
              <span className="rounded-full bg-(--landing-brand-tint) px-2.5 py-1 text-xs font-medium text-(--landing-brand-text)">
                {plan.featured ? "Popular" : "badge" in plan && plan.badge}
              </span>
            )}
          </div>

          <div className="mt-2 flex items-baseline gap-1">
            {"originalPrice" in plan && plan.originalPrice && (
              <span className="mr-1 text-lg text-foreground/40 line-through">
                {plan.originalPrice}
              </span>
            )}
            <span className="text-3xl font-semibold tracking-tight">
              {plan.price}
            </span>
            {plan.priceSuffix && (
              <span className="text-sm text-foreground/55">
                {plan.priceSuffix}
              </span>
            )}
            {"discount" in plan && plan.discount && (
              <span className="ml-1.5 self-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-500">
                {plan.discount}
              </span>
            )}
          </div>

          <p className="mt-3 text-sm leading-6 text-foreground/65">
            {plan.name === "Self-host" && (
              <strong className="mb-1 block font-medium text-foreground">{selfHostSubtitle}</strong>
            )}
            {plan.description}
          </p>

          <ul className="mt-6 mb-8 space-y-3">
            {plan.features.map((feature) => (
              <li key={feature} className="flex items-start gap-2.5 text-sm">
                <Check
                  className={`mt-0.5 size-4 shrink-0 ${
                    plan.featured
                      ? "text-(--landing-brand-text)"
                      : "text-foreground"
                  }`}
                />
                <span className="text-foreground/75">{feature}</span>
              </li>
            ))}
          </ul>

          <PricingCTA
            label={plan.cta}
            product={
              plan.name === "Pro"
                ? "pro"
                : plan.name === "Self-host"
                  ? "selfhost"
                  : undefined
            }
            onOpenAuth={openAuth}
            className={`mt-auto w-full cursor-pointer rounded-lg px-4 py-2.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-70 ${
              plan.featured
                ? "bg-[#0041aa] text-white hover:bg-[#0041aa]/90"
                : "bg-foreground text-background hover:bg-foreground/90"
            }`}
          />
        </div>
      ))}
    </div>
  );
};

export const PricingSection = () => (
  <Section id="pricing">
    <SectionHeading
      eyebrow="Pricing"
      title="Simple pricing that scales with you."
      description="Both paid plans include all editing and recording tools. Pro includes managed recording and the option to use your own keys."
    />
    <PricingCards />
  </Section>
);

export const FaqSection = ({
  items = defaultFaqs,
  title = "Everything you need to know before you record.",
}: {
  items?: { question: string; answer: string }[];
  title?: string;
}) => {
  const [openFaq, setOpenFaq] = useState<number | null>(null);

  return (
    <section id="faq" className="bg-background px-4 py-20 sm:px-6">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: items.map(({ question, answer }) => ({
            "@type": "Question",
            name: question,
            acceptedAnswer: { "@type": "Answer", text: answer },
          })),
        }}
      />
      <div className="mx-auto grid max-w-5xl gap-10 md:grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] md:gap-16">
        <div>
          <p className="text-sm font-medium text-foreground/60">FAQ</p>
          <h2 className="font-bricolage mt-2 text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            {title}
          </h2>
        </div>

        <div className="divide-y divide-border border-y border-border">
          {items.map(({ question, answer }, index) => {
            const isOpen = openFaq === index;
            return (
              <div key={question} className="py-5">
                <button
                  type="button"
                  onClick={() => setOpenFaq(isOpen ? null : index)}
                  aria-expanded={isOpen}
                  className="group flex w-full cursor-pointer items-center justify-between gap-4 text-left text-base font-medium text-foreground transition-colors hover:text-(--landing-brand-text)"
                >
                  {question}
                  <span
                    className={`text-xl font-normal text-foreground/55 transition-[transform,color] duration-300 group-hover:text-(--landing-brand-text) ${
                      isOpen ? "rotate-45" : ""
                    }`}
                  >
                    +
                  </span>
                </button>
                <div
                  className={`grid transition-all duration-300 ease-out ${
                    isOpen
                      ? "grid-rows-[1fr] opacity-100"
                      : "grid-rows-[0fr] opacity-0"
                  }`}
                >
                  <div className="overflow-hidden">
                    <p className="max-w-xl pt-3 text-sm leading-6 text-foreground/65">
                      {answer}
                    </p>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
