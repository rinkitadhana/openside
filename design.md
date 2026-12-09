# Openside design

How Openside looks and why. Read this before building UI in `web/`. When in
doubt, copy an existing pattern from the same surface instead of inventing one.

## Principles

- **Quiet and neutral.** Grayscale surfaces, one blue accent, no gradients on
  UI chrome. Color carries meaning, not decoration.
- **Reuse before you invent.** New sections copy an existing section's
  structure. New call or recorder controls copy `LiveKitControls`.
- **No template look.** No generic icon-card grids, fake progress bars, dashed
  "your name here" placeholders or filler content.
- **Motion is rare.** Only the home hero animates in. Everything else is
  instant or a 150ms fade.

## Brand

- **Mark:** a tilde wave in a dark block (`web/public/logo/logo-dark.png`) or a
  light block (`logo-light.png`). Pick the one that contrasts with its
  background: the light logo on light surfaces, the dark logo on dark ones.
- **Wordmark:** `OPENSIDE`, uppercase, bold, set beside the mark.
- **Brand blue:** `#0041aa` (`--brand`). Used for the accent, the focus ring
  and the mobile nav panel. On dark landing surfaces it lifts to `#7ea6ff`.
- **Social and OG images:** `#1c1c1c` background, `#f2f2f2` text, Public Sans
  or Anton. Keep text away from the bottom-left, where the profile picture sits.

## Typography

| Role | Font | Usage |
| --- | --- | --- |
| Body, UI | Public Sans | Default on `body` |
| Display | Bricolage Grotesque | `font-bricolage` on headings, `font-semibold tracking-tight` |

Scale in practice:

- Page hero: `text-3xl sm:text-[2.5rem] leading-[1.2] font-semibold`
- Section title: `text-2xl sm:text-3xl font-semibold tracking-tight`
- Card title: `text-lg font-semibold tracking-tight` (marketing), `text-sm font-semibold` (app)
- Body: `text-sm` in the app, `text-base leading-7` for marketing descriptions
- Meta and labels: `text-xs`; tiny badges use `text-[0.65rem] uppercase tracking-wide`
- Numbers that change (timers, percentages) use `tabular-nums`

## Color tokens

All defined in `web/src/styles/globals.css`. Never hard-code a gray. Use a token.

### Surfaces

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `background` | `#ffffff` | `#0a0a0b` | Page canvas |
| `primary` | `#f1f1f4` | `#141417` | Raised surface: cards, panels, inputs |
| `muted` | `#ebebf0` | `#1f1f23` | Hover fills, chips, tracks |
| `border` | `#dededf` | `#2b2b31` | Hairlines, one step past `muted` |
| `foreground` | `#131316` | `#f4f4f5` | Text, strong neutral |

The landing page (`.landing`) has its own slightly warmer palette plus
`--landing-chip`, `--landing-line` and the `--landing-brand-*` tints.

### Text tiers

Four opaque tiers, so text reads the same on any surface. Don't use opacity
for text in the app.

- `text-foreground`: titles, primary copy
- `text-fg-muted`: secondary copy, active icons
- `text-fg-subtle`: metadata, labels, inactive icons
- `text-fg-faint`: separators, placeholders, disabled

### Status

`success`, `warning`, `danger`, `info`. They are tuned per theme, so they stay
readable on white without glowing on black.

- Solid: `bg-danger text-white`
- Tinted badge: `bg-danger/10 text-danger ring-1 ring-danger/25`
- Quiet control: `text-danger hover:bg-danger/10`

Legacy names (`call-*`, `secondary`, `accent`, `destructive`, …) are aliases.
Use the new names in new code.

## Shape and spacing

- Radius base is `0.625rem`. Controls use `rounded-md` or `rounded-lg`, cards
  `rounded-xl`, large panels and modals `rounded-2xl`.
- Icon tiles are square with rounded corners (`rounded-lg` or `rounded-xl`),
  never circles. Circles are only for avatars and the play button.
- Borders are 1px `border-border`. Soft borders on call UI: `border-call-border/50`.
- Shadows are rare. They go on floating things only (popovers, menus, the
  launch video), never on flat cards.
- Common gaps: `gap-1.5`, `gap-2`, `gap-3`. Control heights: `h-8`, `h-9`, `h-10`.
- Marketing content width is `max-w-5xl`. Sections use `px-4 py-20 sm:px-6`.

## Components

### Buttons

Use `components/shared/ui/button.tsx` (cva variants `default`, `outline`,
`secondary`, `ghost`, `destructive`, `link`; sizes `sm`, `default`, `lg`, `icon`).

- Primary action: `bg-foreground text-background hover:bg-foreground/90 rounded-lg`
- On the dark hero: white button with `text-[#131313]`, next to a `#131313` button
- Icon button: `size-9 rounded-lg hover:bg-muted`
- Pointer cursor on every button and link; `not-allowed` when disabled

### Cards

- App card: `rounded-xl border border-border bg-white p-4 dark:bg-[#232327]`,
  with an icon tile, a `text-sm font-semibold` title and a `text-xs text-fg-muted` line
- Marketing card: `rounded-2xl border border-border bg-foreground/[0.03] p-6`
- Icon tile: `size-10 rounded-lg bg-muted` (app) or `size-11 rounded-xl` with the
  brand tint (marketing)

### Segmented control

A `rounded-lg bg-muted p-1` track with `rounded-md` options. The active
option is `bg-background text-foreground shadow-sm`. Inactive options are
`text-foreground/60` until hovered.

### Badges and pills

- Status badge: tinted badge recipe above, `rounded-md px-1.5 py-0.5`
- Hero eyebrow: `rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs`
- Section eyebrow: plain `text-sm font-medium text-foreground/60`, no pill

### Menus and popovers

Radix dropdowns from `components/shared/ui/dropdown-menu.tsx`. Checkable items
use `FiCheckSquare` / `FiSquare`. Inside a call or the recorder, menus need
`z-[100]` to sit above the overlays (`z-[90]`).

### Modals

- Backdrop: `fixed inset-0 z-[100] bg-black/55 backdrop-blur-sm`
- Panel: `rounded-2xl border border-border/50`, `p-5 sm:p-6`
- Motion: `backdropMotion` and `panelMotion` from `hooks/usePresence`
  (fade plus zoom-95, 150ms)

### Call and recorder controls

`components/Space/livekit/LiveKitControls.tsx` is the reference. It covers the
Record button, the split mic/camera toggle with a chevron device menu, and
hover cards. New controls copy its classes.

## Marketing pages

- **Hero:** the dark photo band (`hero-bg.webp`) with white text. Eyebrow pill,
  Bricolage title, `text-white/80` description, then two CTAs.
- **Section:** `Section` + `SectionHeading` from `landing/sections.tsx`
  (eyebrow, title, optional description, left-aligned).
- **Layouts to reuse:** two-column copy beside a bordered list
  (`divide-y divide-border border-y`), `gap-px` bordered grids, plain link rows.
- **Dividers:** a full-width `border-t` with small square markers at the ends.
- **Footer:** the same photo as the hero, darkened with a black gradient.

## Motion

- Only the home hero animates in (`hero-rise`, `hero-box`). They are pure CSS,
  staggered with `--i`, and turned off for `prefers-reduced-motion`.
- No scroll-triggered reveals or `whileInView`.
- UI transitions: `transition-colors`, popovers and modals 150ms.
- Loading placeholders: `skeleton-shimmer`.

## Icons

`lucide-react` first, `react-icons/fi` (Feather) second. Default size `size-4`;
dense UI uses `size-3.5`. Brand marks come from `react-icons/fa6`.

## Theme

Class-based dark mode (`.dark`), following the system theme by default. Every
surface must work in both themes. Check dark mode before shipping. Selection
colors invert (foreground background, background text).
