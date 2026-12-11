// Copy and data shared by the marketing pages.

import {
  BookOpen,
  Briefcase,
  Bug,
  Captions,
  Clapperboard,
  Code2,
  EyeOff,
  GraduationCap,
  Handshake,
  Headphones,
  HeartHandshake,
  Inbox,
  KeyRound,
  Layers,
  Lock,
  Megaphone,
  MessageSquareQuote,
  MessagesSquare,
  Mic,
  Mic2,
  Monitor,
  MonitorPlay,
  Podcast,
  Presentation,
  Radio,
  Rocket,
  Scissors,
  ScrollText,
  Search,
  Send,
  Server,
  Share2,
  ShieldCheck,
  UploadCloud,
  UserCheck,
  Users,
  Users2,
} from "lucide-react";

export const features = [
  {
    icon: Mic,
    title: "High-quality local recording",
    description:
      "Recording happens locally in your browser, so bad internet never lowers quality. If your connection drops, the file uploads later.",
  },
  {
    icon: Layers,
    title: "Tracks, downloads, and backup",
    description:
      "You get separate audio and video files for each person. Download them as MP4, MP3, or WAV, and turn on cloud backup.",
  },
  {
    icon: Monitor,
    title: "Screen recorder",
    description:
      "A Loom-like way to record quick demos, tutorials, and updates. Capture what you need, then share it with a single link.",
  },
  {
    icon: Share2,
    title: "Share links and comments",
    description:
      "Send each recording with its own link. People can leave comments on it, and you can disable or replace that link any time you want.",
  },
  {
    icon: Scissors,
    title: "Video editor",
    description:
      "Edit right in the browser. Cut, trim, and rearrange each track, add text, music, and logos, then export to MP4, MP3, or WAV.",
  },
  {
    icon: Captions,
    title: "AI transcripts and captions",
    description:
      "Every recording gets an accurate transcript. Edit by text, fix words once, and burn styled captions into your export.",
  },
  {
    icon: ScrollText,
    title: "Teleprompter",
    description:
      "Read your script without looking away. It scrolls on its own, with speed and text-size controls, and saves your draft.",
  },
  {
    icon: Radio,
    title: "Livestream to YouTube and Twitch",
    description:
      "Go live from your Space to YouTube and Twitch while still recording every guest locally in full quality.",
  },
];

// Short labels only - people scan this, they don't read it.
export const useCases = [
  { icon: Podcast, title: "Podcasts" },
  { icon: MessagesSquare, title: "Interviews" },
  { icon: Radio, title: "Livestreams" },
  { icon: Presentation, title: "Webinars" },
  { icon: Mic2, title: "Talk shows" },
  { icon: Users2, title: "Panels" },
  { icon: MessageSquareQuote, title: "Testimonials" },
  { icon: Inbox, title: "Guest submissions" },
  { icon: MonitorPlay, title: "Product demos" },
  { icon: GraduationCap, title: "Courses" },
  { icon: BookOpen, title: "Tutorials" },
  { icon: Rocket, title: "Onboarding" },
  { icon: Clapperboard, title: "Social clips" },
  { icon: ScrollText, title: "Scripted videos" },
  { icon: Briefcase, title: "Client calls" },
  { icon: Handshake, title: "Sales calls" },
  { icon: Search, title: "User research" },
  { icon: UserCheck, title: "Hiring" },
  { icon: HeartHandshake, title: "Coaching" },
  { icon: Bug, title: "Bug reports" },
  { icon: Send, title: "Async updates" },
  { icon: Users, title: "Team meetings" },
  { icon: Megaphone, title: "All-hands" },
  { icon: Headphones, title: "Voiceovers" },
];

export const faqs = [
  {
    question: "How much does Openside cost?",
    answer:
      "There are three plans. Demo lets you try it with limits. Pro is $8.99 a month and runs on our infrastructure. Self-host is a one-time $14.99 that unlocks unlimited recording on your own LiveKit and Cloudflare R2 keys.",
  },
  {
    question: "How does Openside work?",
    answer:
      "Create a recording space, invite participants with a link, and record from your browsers. When you finish, Openside processes the files into a mixed recording and separate participant tracks that you can download or share.",
  },
  {
    question: "What happens if someone's internet connection is unstable?",
    answer:
      "Openside records each person's audio and video in their browser, rather than relying on a compressed live stream. A brief connection drop will not lower the quality of footage already captured; it uploads when the connection returns.",
  },
  {
    question: "Can I edit my recordings?",
    answer:
      "Yes, on Pro and Self-host. The browser editor lets you cut and trim each track, edit from the transcript, add text, music, logos, and captions, then export to MP4, MP3, or WAV.",
  },
  {
    question: "Can I livestream while I record?",
    answer:
      "Yes. Go live from your Space to YouTube and Twitch, while every participant is still recorded locally in full quality.",
  },
  {
    question: "Can I download and share my recordings?",
    answer:
      "Yes. Download video as MP4 or WebM and audio as MP3 or WAV, with a separate track for every participant. You can also share a link so people can watch and comment, then disable or replace it whenever you need to.",
  },
];

export const recordingPoints = [
  {
    icon: Lock,
    title: "Recorded on your device",
    description:
      "Your audio and video are captured right in your browser and saved in small chunks as you record.",
  },
  {
    icon: UploadCloud,
    title: "Sent straight to storage",
    description:
      "Each chunk uploads directly to storage over an encrypted connection, instead of streaming through our servers.",
  },
  {
    icon: Share2,
    title: "Private until you share",
    description:
      "Recordings are private by default. You create a share link only when you want to, and can switch it off anytime.",
  },
  {
    icon: ShieldCheck,
    title: "Delete whenever you want",
    description:
      "Remove any recording at any time. It's gone from storage, not just hidden from view.",
  },
];

export const selfHostPoints = [
  {
    icon: Server,
    title: "Run it on your own infra",
    description:
      "Connect your own LiveKit and R2 to keep recordings on your infrastructure.",
  },
  {
    icon: KeyRound,
    title: "Your keys are encrypted",
    description:
      "The API keys you add are encrypted with AES-256-GCM before they're stored, so they're never saved in plain text.",
  },
  {
    icon: EyeOff,
    title: "Keys are never read back",
    description:
      "Once saved, your keys are masked everywhere. The app only ever shows you a hidden preview, never the full value.",
  },
  {
    icon: Code2,
    title: "Open source and auditable",
    description:
      "Every line of Openside is public, so you can check for yourself exactly how your data and keys are handled.",
  },
];

export const pricingPlans = [
  {
    name: "Demo",
    price: "Free",
    priceSuffix: "",
    description: "Try Openside instantly, no keys or setup required.",
    features: [
      "720p recording",
      "44.1kHz audio",
      "15 minutes of recording",
      "Up to 2 participants",
      "48-hour retention",
      "Includes watermark",
      "Separate participant tracks",
      "Screen recorder",
      "No setup required",
    ],
    cta: "Try the demo",
    featured: false,
  },
  {
    name: "Pro",
    price: "$8.99",
    priceSuffix: "/mo",
    description:
      "Managed infrastructure with zero setup. Just hit record and we handle the rest.",
    features: [
      "Up to 4K recording",
      "48kHz audio",
      "20 hours of recording per month",
      "Up to 5 participants",
      "30-day recording retention",
      "No watermark",
      "Separate participant tracks",
      "Cloud backup",
      "Screen recorder",
      "Upload videos with share links",
      "Video editor",
      "AI transcripts and captions",
      "Livestream to YouTube and Twitch",
      "Brand presets",
      "Teleprompter",
    ],
    cta: "Start with Pro",
    featured: true,
  },
  {
    name: "Self-host",
    price: "$14.99",
    originalPrice: "$39.99",
    badge: "One-time",
    discount: "62% off",
    priceSuffix: "",
    description:
      "Pay once, then record unlimited on your own LiveKit and R2 keys.",
    features: [
      "Up to 4K recording",
      "48kHz audio",
      "Unlimited recording",
      "Unlimited participants",
      "Unlimited retention",
      "No watermark",
      "Separate participant tracks",
      "Cloud backup",
      "Screen recorder",
      "Upload videos with share links",
      "Video editor",
      "AI transcripts and captions",
      "Livestream to YouTube and Twitch",
      "Brand presets",
      "Teleprompter",
    ],
    cta: "Buy self-host",
    featured: false,
  },
];

// Real posts from people using Openside. Quote them as written.
export const testimonials = [
  {
    name: "Alok Pandey",
    handle: "AlokPandey37305",
    avatar: "/img/testimonials/AlokPandey37305.jpg",
    quote: "Okay, video quality already feels better then loom honestly",
    url: "https://x.com/AlokPandey37305/status/2121673233812639771",
  },
  {
    name: "momo",
    handle: "random_noob33",
    avatar: "/img/testimonials/random_noob33.jpg",
    quote:
      "This is soo good. Gonna use this for all my online meets now🔥🔥 great product",
    url: "https://x.com/random_noob33/status/2131325248264085958",
  },
  {
    name: "grim",
    handle: "grimcodes",
    avatar: "/img/testimonials/grimcodes.jpg",
    quote: "damn dude! this is a super useful product\n\ncongrats on the launch and thank you for shipping it 🤝",
    url: "https://x.com/grimcodes/status/2116067384993935764",
  },
  {
    name: "Namaste",
    handle: "NyamaStay",
    avatar: "/img/testimonials/NyamaStay.jpg",
    quote: "I starred the repo, I liked, I shared, I bookmarked, I even shared this with my grandma. Please let it be me, because I am tired of Riverside, I am so tired😩",
    url: "https://x.com/NyamaStay/status/2121673484799471778",
  },
  {
    name: "Manish Kumar Shah",
    handle: "manishkumar_dev",
    avatar: "/img/testimonials/manishkumar_dev.jpg",
    quote: "Such a useful tool for creators. Great launch!",
    url: "https://x.com/manishkumar_dev/status/2121657019241463874",
  },
  {
    name: "Sripathi Teja",
    handle: "sripathiteja4",
    avatar: "/img/testimonials/sripathiteja4.jpg",
    quote: "This solves a real problem!",
    url: "https://x.com/sripathiteja4/status/2121638753181823481",
  },
  {
    name: "Sakshi Sugandhi",
    handle: "SakshiSugandhi",
    avatar: "/img/testimonials/SakshiSugandhi.jpg",
    quote: "This could save people a lot of money",
    url: "https://x.com/SakshiSugandhi/status/2121636898213073002",
  },
  {
    name: "Terry Carson",
    handle: "mrterrycarson",
    avatar: "/img/testimonials/mrterrycarson.jpg",
    quote: "That's awesome! Congrats on the launch. That self-hostable option is pretty neat. Vote me in..Thanks",
    url: "https://x.com/mrterrycarson/status/2121674603055775841",
  },
  {
    name: "Ruturaj",
    handle: "rutu_3",
    avatar: "/img/testimonials/rutu_3.jpg",
    quote: "Recording game has been changed bro",
    url: "https://x.com/rutu_3/status/2121634271823884616",
  },
  {
    name: "abhinav (e/acc)",
    handle: "AbhinavXJ",
    avatar: "/img/testimonials/AbhinavXJ.jpg",
    quote: "rip riverside\nW product",
    url: "https://x.com/AbhinavXJ/status/2121689812868759894",
  },
  {
    name: "Haster.",
    handle: "Haster18_",
    avatar: "/img/testimonials/Haster18_.jpg",
    quote: "This could be amazing and saving lost of money",
    url: "https://x.com/Haster18_/status/2121662628221288767",
  },
  {
    name: "Mahesh Nandigam",
    handle: "maheshn_dev",
    avatar: "/img/testimonials/maheshn_dev.jpg",
    quote: "Using it \nTonight live pod shooting\nLet's see how it goes",
    url: "https://x.com/maheshn_dev/status/2121966850573840597",
  },
  {
    name: "Saïd Aitmbarek",
    handle: "SaidAitmbarek",
    avatar: "/img/testimonials/SaidAitmbarek.jpg",
    quote: "dope, starred and cloning🔥",
    url: "https://x.com/SaidAitmbarek/status/2122078975078146058",
  },
  {
    name: "visitor",
    handle: "whysooharsh",
    avatar: "/img/testimonials/whysooharsh.jpg",
    quote: "been a while waiting for this one 😁😁",
    url: "https://x.com/whysooharsh/status/2121658165595132397",
  },
  {
    name: "Anshu",
    handle: "101xanshu",
    avatar: "/img/testimonials/101xanshu.jpg",
    quote: "great product 🔥",
    url: "https://x.com/101xanshu/status/2121633287131324858",
  },
];

export const sponsorUrl = "https://github.com/sponsors/rinkitadhana";
export const discordInviteUrl = "https://discord.gg/chWCvASzP";

// Add sponsors here as they come in; the section shows an empty state until
// then. `avatar` is a company logo or a person's photo; without one the card
// shows initials. Example:
// { name: "Jane Doe", amount: 10, interval: "month", since: "Nov 2026",
//   message: "Keep it up!", socials: { x: "https://x.com/jane" } }
export const sponsors: {
  name: string;
  amount: number;
  interval: "month" | "once";
  // When they started sponsoring, or when they gave if one-time.
  since: string;
  message?: string;
  avatar?: string;
  socials?: {
    website?: string;
    x?: string;
    github?: string;
    linkedin?: string;
  };
}[] = [];

