import { selfHostFaqs } from "@/lib/paidFeatures";
import type { ReactNode } from "react";
import { Check, Minus } from "lucide-react";

import MarketingLayout, {
  SectionDivider,
} from "@/components/landing/MarketingLayout";
import {
  FaqSection,
  PageHero,
  PricingSection,
  Section,
  SectionHeading,
} from "@/components/landing/sections";

const PLAN_NAMES = ["Demo", "Pro", "Self-host"] as const;

// One row per capability; `true`/`false` render as a check or a dash.
const comparisonRows: { label: string; values: (ReactNode | boolean)[] }[] = [
  { label: "Price", values: ["Free", "$8.99/mo", "$14.99 one-time"] },
  { label: "Video quality", values: ["720p", "Up to 4K", "Up to 4K"] },
  { label: "Audio quality", values: ["44.1kHz", "48kHz", "48kHz"] },
  {
    label: "Recording time",
    values: ["15 minutes", "20 hours per month", "Unlimited"],
  },
  { label: "Participants", values: ["Up to 2", "Up to 5", "Unlimited"] },
  { label: "Retention", values: ["48 hours", "30 days", "Unlimited"] },
  { label: "Use your own LiveKit and R2 keys", values: [false, "Optional", "Required"] },
  { label: "No watermark", values: [false, true, true] },
  { label: "Separate participant tracks", values: [true, true, true] },
  { label: "Draft transcripts during recording", values: [false, true, true] },
  { label: "Early Studio track previews", values: [false, true, true] },
  { label: "Screen recorder", values: [true, true, true] },
  { label: "Cloud backup", values: [false, true, true] },
  {
    label: "Upload videos",
    values: [false, "Up to 2 GB each", "Up to 5 GB each"],
  },
  { label: "Video editor and AI captions", values: [false, true, true] },
  { label: "Guest recording requests", values: [false, true, true] },
  { label: "Livestreaming", values: [false, true, true] },
  { label: "Brand presets and teleprompter", values: [false, true, true] },
  {
    label: "Setup",
    values: [
      <span className="text-green-500">None</span>,
      <span className="text-green-500">None</span>,
      <span className="text-red-400">Your LiveKit and R2 keys</span>,
    ],
  },
];

const pricingFaqs = [
  {
    question: "Is there a free plan?",
    answer:
      "Yes. The Demo plan is free and needs no setup. It includes 15 minutes of recording at 720p with up to 2 participants, recordings are kept for 48 hours, and they include a watermark.",
  },
  {
    question: "What does Pro include?",
    answer:
      "Pro costs $8.99 a month and includes Self-host. With managed recording, you get up to 4K video, 48kHz audio, 20 hours of recording per month, up to 5 participants, 30-day retention, cloud backup, video uploads with share links and comments, early Studio track previews, and no watermark.",
  },
  ...selfHostFaqs,
  {
    question: "Can I cancel anytime?",
    answer:
      "Yes. You keep Pro until the end of your current billing period. Then Demo’s 48-hour limit applies from the end of each managed recording. Download anything you want to keep before Pro ends. Recordings already 48 hours old may be deleted immediately.",
  },
  {
    question: "Who handles payments?",
    answer:
      "Payments are processed by Polar, which acts as the merchant of record and handles checkout, taxes, and invoices.",
  },
  {
    question: "What happens when a recording expires?",
    answer:
      "We automatically delete managed recordings after 30 days on Pro or 48 hours on Demo. Switching to Self-host leaves these deadlines in place. We never delete recordings in your own bucket.",
  },
];

const CellValue = ({ value }: { value: ReactNode | boolean }) => {
  if (value === true) {
    return (
      <Check
        aria-label="Included"
        className="size-4 text-(--landing-brand-text)"
      />
    );
  }
  if (value === false) {
    return (
      <Minus aria-label="Not included" className="size-4 text-foreground/35" />
    );
  }
  return <>{value}</>;
};

const PricingPage = () => (
  <MarketingLayout
    hero={
      <PageHero
        eyebrow="Pricing"
        title="Start free or choose a plan for openside.pro"
        description="Try the free demo, get managed recording for $8.99 a month, or pay $14.99 once to use your own LiveKit and R2 keys. We run the app on every plan."
      />
    }
  >
    <PricingSection />
    <SectionDivider />
    <Section id="compare">
      <SectionHeading
        eyebrow="Compare"
        title="Compare plans side by side."
        description="Pro limits below apply to managed recording. When you connect your own keys on Pro, the Self-host limits apply."
      />
      <div className="mt-10 overflow-x-auto rounded-2xl border border-border">
        <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-border bg-primary">
              <th
                scope="col"
                className="px-5 py-4 font-medium text-foreground/60"
              >
                Plan
              </th>
              {PLAN_NAMES.map((name) => (
                <th
                  key={name}
                  scope="col"
                  className="font-bricolage px-5 py-4 text-base font-semibold text-foreground"
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {comparisonRows.map(({ label, values }) => (
              <tr key={label}>
                <th
                  scope="row"
                  className="px-5 py-3.5 font-medium text-foreground/80"
                >
                  {label}
                </th>
                {values.map((value, index) => (
                  <td
                    key={PLAN_NAMES[index]}
                    className="px-5 py-3.5 text-foreground/70"
                  >
                    <CellValue value={value} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
    <SectionDivider />
    <FaqSection
      items={pricingFaqs}
      title="Questions about plans and billing."
    />
  </MarketingLayout>
);

export default PricingPage;
