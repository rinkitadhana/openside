export const selfHostSubtitle = "Your infrastructure. Our managed platform.";
export const selfHostNotice =
  "For openside.pro only. This purchase won’t activate a separate installation. Deploying the app from GitHub is free.";

export const selfHostFaqs = [
  {
    question: "Does Self-host include all Pro tools?",
    answer:
      "Yes. Pay $14.99 once, then connect LiveKit and Cloudflare R2 in Settings → Self-host on openside.pro. You get all paid tools without a Pro subscription. Openside sets no limits on recording time, participants or retention when you use your own keys. Your providers’ limits still apply.",
  },
  {
    question: "Can I activate Self-host on my own installation?",
    answer:
      "No. The Self-host plan is for openside.pro, where we run the app, database, servers and processing workers. You can deploy the open-source app from GitHub for free and manage those components yourself. Purchases on openside.pro do not transfer to independent installations.",
  },
  {
    question: "Do I need to buy Self-host if I already have Pro?",
    answer:
      "No. Active Pro subscribers can connect their own keys at no extra charge. If your subscription ends, you keep Self-host access only if you also own the one-time plan.",
  },
  {
    question: "Are there additional costs when I use my own keys?",
    answer:
      "You pay LiveKit and Cloudflare R2 directly for your usage. For AI transcripts and captions on these recordings, add your own Groq API key. Groq may charge for that usage.",
  },
];

export const paidPlanFeatures = (plan: "pro" | "selfhost") => [
  "Up to 4K recording",
  "48kHz audio",
  plan === "pro" ? "20 hours of recording per month" : "Unlimited recording",
  plan === "pro" ? "Up to 5 participants" : "Unlimited participants",
  plan === "pro" ? "30-day recording retention" : "Unlimited retention",
  plan === "pro"
    ? "Self-host included at no extra cost"
    : "Included with active Pro",
  "No watermark",
  "Separate participant tracks",
  "Cloud backup",
  "Screen recorder",
  "Upload videos with share links",
  "Guest recording requests",
  "Video editor",
  "AI transcripts and captions",
  "Studio track previews before the final video is ready",
  "Draft transcripts during recording",
  "Livestream to YouTube and Twitch",
  "Brand presets",
  "Teleprompter",
];
