import type { JSX } from "react";

/**
 * The status icons: one glyph for terminals, one for builds.
 *
 * Monochrome and drawn with `currentColor`, so a state is a colour rather than a different
 * picture — the shape says which thing is being talked about, the colour says how it is doing.
 * Kept to one or two strokes each: at thirteen pixels anything more turns into a smudge.
 *
 * The change's own state is not here: it is the coloured bar down the left of its row, which
 * needs no glyph and reads from further away.
 */

const size = { width: 13, height: 13, viewBox: "0 0 16 16" } as const;

/** Terminals: a prompt. */
export function TerminalIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M2.5 4l3.5 4-3.5 4" />
      <path d="M8.5 12.5h5.5" />
    </svg>
  );
}

/** New: a plus. */
export function PlusIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

/** A branch: the two dots it connects, and the line between them — the change's row shows it
 * beside the branch's name. */
export function BranchIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <circle cx="4.5" cy="3.5" r="1.7" />
      <circle cx="4.5" cy="12.5" r="1.7" />
      <circle cx="11.5" cy="5.5" r="1.7" />
      <path d="M4.5 5.2v5.6" />
      <path d="M11.5 7.2c0 2.7-2.6 3.3-5.4 4" />
    </svg>
  );
}

/** Builds: the button you press to start one. */
export function CiIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg {...size} fill="currentColor" role="img" aria-label={title}>
      <title>{title}</title>
      <path d="M4 2.8l9 5.2-9 5.2z" />
    </svg>
  );
}

/** Coding agents: a head with eyes and an antenna — the machine that talks back. */
export function AgentIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="3" y="5.5" width="10" height="7.5" rx="2" />
      <path d="M8 5.5V2.5" />
      <path d="M5.75 9.25h.01M10.25 9.25h.01" />
    </svg>
  );
}

/** Settings: a gear — the column's bottom row, where you go once in a while. The one glyph drawn
 * on a 24 grid: the familiar cog outline, which at thirteen pixels a hand-drawn tooth ring turns
 * into a sunburst. */
export function GearIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/** The navigation toggle a narrow window shows: a menu. Three strokes, the same weight as the
 * other glyphs. */
export function MenuIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M2.5 4.5h11" />
      <path d="M2.5 8h11" />
      <path d="M2.5 11.5h11" />
    </svg>
  );
}

/** Power: the ring with its gap and stem — the once-in-a-while control that powers machines
 * down when their agents are done. */
export function PowerIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M8 1.5v6" />
      <path d="M4.7 3.6a5 5 0 1 0 6.6 0" />
    </svg>
  );
}

/** Updates: an arrow turning back on itself — the app fetching its own new version. */
export function UpdateIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M8 11.5V3M4.5 6.5 8 3l3.5 3.5" />
      <path d="M3 13.2h10" />
    </svg>
  );
}

/** A pane that can be driven from the keyboard: a keyboard, because that is what it opens. */
export function KeysIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="1.5" y="4" width="13" height="8" rx="1.5" />
      <path d="M4.6 7h.01M8 7h.01M11.4 7h.01" />
      <path d="M5.5 9.8h5" />
    </svg>
  );
}

/** Refreshing a page's own data: a full circle closing on its arrowhead, which is the same idea as
 * the update arrow and has to read differently — this one re-reads what the page already shows,
 * it does not fetch a new version of the app. Two arcs with their own heads, drawn as one turn. */
export function RefreshIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M2.8 6.2A5.3 5.3 0 0 1 13 5.4" />
      <path d="M13.2 9.8A5.3 5.3 0 0 1 3 10.6" />
      <path d="M12.4 2.2l.6 3.4-3.3-.7" />
      <path d="M3.6 13.8L3 10.4l3.3.7" />
    </svg>
  );
}

/* The column's and the tab row's glyphs. Same sixteen-unit frame and `currentColor` as the status
 * icons, at the size the rule that places them sets: an entry says what it is before its name,
 * and a view says which view it is. */

/** A menu that opens below its button: the chevron every menu trigger wears. */
export function ChevronDownIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </svg>
  );
}

/** The overview: the list of changes, drawn as a page split by a heading line. */
export function ChangesIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M2 6.5h12" />
    </svg>
  );
}

/** A prompt: something sent to be acted on, not something read. */
export function BoltIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M9 2 4 9h3.4L7 14l5-7H8.6z" />
    </svg>
  );
}

/** A container profile: a box, what a session's container is made from. */
export function ContainerIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M8 1.8 13.5 4.8v6.4L8 14.2 2.5 11.2V4.8z" />
      <path d="M2.5 4.8 8 7.8l5.5-3M8 7.8v6.4" />
    </svg>
  );
}

/** A skill: a sparkle, what an agent can do that it was taught. */
export function SkillIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M7 2.5 8.3 6 12 7.3 8.3 8.6 7 12.2 5.7 8.6 2 7.3 5.7 6z" />
      <path d="M12.5 10.5v3M11 12h3" />
    </svg>
  );
}

/** Subagents: one conversation opening two, the second still going. */
export function HarnessIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M3 4h10M3 8h10M3 12h10" />
      <circle cx="6" cy="4" r="1.5" fill="var(--bg, #000)" />
      <circle cx="10" cy="8" r="1.5" fill="var(--bg, #000)" />
      <circle cx="5" cy="12" r="1.5" fill="var(--bg, #000)" />
    </svg>
  );
}

export function SubagentsIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <circle cx="4" cy="4" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="12" cy="5.5" r="1.7" />
      <path d="M4 5.7V9a3 3 0 0 0 3 3h3.3" />
      <path d="M5.7 4h3.8a2.5 2.5 0 0 1 2.5 2.5V4.5" />
    </svg>
  );
}

/** Leftovers: work that stayed behind when something else moved on. */
export function LeftoversIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M2.5 4.5h11l-1 9h-9z" />
      <path d="M6 4.5V2.5h4v2" />
    </svg>
  );
}

/** Questions: what the agents of this workspace's changes asked. */
export function QuestionsIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M6.2 6.3a1.9 1.9 0 0 1 3.7.6c0 1.2-1.9 1.6-1.9 2.7" />
      <path d="M8 11.6v.1" />
    </svg>
  );
}

/** Events: what happened, as a list along a line of time. */
export function EventsIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M3.5 2v12" />
      <path d="M3.5 4h.01M3.5 8h.01M3.5 12h.01" strokeWidth="3.2" />
      <path d="M7 4h6.5M7 8h4.5M7 12h6.5" />
    </svg>
  );
}

/** Workers: machines in a rack, each with its light. */
export function WorkersIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
      <rect x="2" y="9" width="12" height="4.5" rx="1" />
      <path d="M4.8 4.75h.01M4.8 11.25h.01" strokeWidth="2.2" />
    </svg>
  );
}

/** Feedback: issues, improvements and ideas logged for this workspace. */
export function FeedbackIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M2.5 3.5h11a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H6.5l-3 2.5v-2.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" />
      <path d="M5.5 7h5" />
      <path d="M5.5 9.2h3" />
    </svg>
  );
}

/** Any other page an extension contributes. */
export function PageIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M3.5 2.5h6l3 3v8h-9z" />
      <path d="M9 2.5v3.5h3.5" />
    </svg>
  );
}

/** The plan: a page of writing. */
export function PlanIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M3.5 2.5h6l3 3v8h-9z" />
      <path d="M6 8h4M6 10.5h4M6 5.5h2" />
    </svg>
  );
}

/** The dashboard: cards of different heights, laid out beside each other. */
export function DashboardIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="2" y="2" width="5.2" height="6.5" rx="1.2" />
      <rect x="8.8" y="2" width="5.2" height="4" rx="1.2" />
      <rect x="8.8" y="7.5" width="5.2" height="6.5" rx="1.2" />
      <rect x="2" y="10" width="5.2" height="4" rx="1.2" />
    </svg>
  );
}

/** Reviewing the change's work: a pane with a tick on it. */
export function ReviewIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M4.5 6.5h4M4.5 9h3" />
      <path d="m9.5 9.6 1.6 1.6 2.4-3" />
    </svg>
  );
}

/** Put a side pane away: a pane with an arrow into its side. Decorative: the button it sits in carries the name. */
export function CollapsePaneIcon(): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3h11v10h-11zM6 3v10M11 6 9 8l2 2" />
    </svg>
  );
}

/** Bring a side pane back: a pane with an arrow out of its side. Decorative: the button it sits in carries the name. */
export function ExpandPaneIcon(): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3h11v10h-11zM6 3v10M9 6l2 2-2 2" />
    </svg>
  );
}

/** Give a view the whole page: two arrows out to the corners. Decorative: the button it sits in carries the name. */
export function MaximizeIcon(): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" />
    </svg>
  );
}

/** Give the terminal its place back: two arrows in from the corners. Decorative: the button it sits in carries the name. */
export function RestoreIcon(): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12.5 7H9V3.5M9 7l4-4M3.5 9H7v3.5M7 9l-4 4" />
    </svg>
  );
}

/** More about the thing beside it: an "i" in a circle. Decorative — the control it sits in carries
 * the name, and a `<title>` here would add the browser's own tooltip on top of the page's. */
export function InfoIcon(): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 7.3v4" />
      <path d="M8 4.8v.01" />
    </svg>
  );
}

/** A person: a user step, one only the user can finish. */
export function UserIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <circle cx="8" cy="5.5" r="2.75" />
      <path d="M2.75 14c.6-2.9 2.75-4.5 5.25-4.5s4.65 1.6 5.25 4.5" />
    </svg>
  );
}

/** A workflow: three steps joined, the last looping back. */
export function WorkflowIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect x="1.75" y="2" width="4.5" height="3.5" rx="1" />
      <rect x="9.75" y="6.25" width="4.5" height="3.5" rx="1" />
      <rect x="1.75" y="10.5" width="4.5" height="3.5" rx="1" />
      <path d="M6.25 3.75h2a1.5 1.5 0 0 1 1.5 1.5v1M9.75 8H8a1.5 1.5 0 0 0-1.5 1.5v1" />
    </svg>
  );
}

/** A halt: two bars, the pause the workflow makes before a step. */
export function HaltIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg {...size} fill="currentColor" role="img" aria-label={title}>
      <title>{title}</title>
      <rect x="4" y="3" width="2.75" height="10" rx="0.75" />
      <rect x="9.25" y="3" width="2.75" height="10" rx="0.75" />
    </svg>
  );
}

const strokeIcon = (title: string, children: JSX.Element): JSX.Element => (
  <svg
    {...size}
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    role="img"
    aria-label={title}
  >
    <title>{title}</title>
    {children}
  </svg>
);

/** Delete: a bin. */
export function TrashIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <path d="M2.5 4.5h11" />
      <path d="M6 4.5v-2h4v2" />
      <path d="M4 4.5l.8 9h6.4l.8-9" />
      <path d="M6.8 7v4.5M9.2 7v4.5" />
    </>,
  );
}

/** Save: a floppy disk. */
export function SaveIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <path d="M2.5 2.5h8.5l2.5 2.5v8.5h-11z" />
      <path d="M5 2.5v3.5h5v-3.5" />
      <path d="M5 13.5v-4h6v4" />
    </>,
  );
}

/** Open (from a catalogue): an open folder. */
export function OpenIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <path d="M2 12.5v-9h4l1.5 1.5h5.5v2" />
      <path d="M2 12.5l2-5.5h10.5l-2 5.5z" />
    </>,
  );
}

/** Enabled: a switch, on. */
export function ToggleOnIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <rect x="1.5" y="4.5" width="13" height="7" rx="3.5" />
      <circle cx="11" cy="8" r="1.8" fill="currentColor" />
    </>,
  );
}

/** Disabled: a switch, off. */
export function ToggleOffIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <rect x="1.5" y="4.5" width="13" height="7" rx="3.5" />
      <circle cx="5" cy="8" r="1.8" />
    </>,
  );
}

/** A web page (a browser tab of a change): a globe. */
export function GlobeIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M2 8h12" />
      <path d="M8 2c1.8 1.7 2.6 3.7 2.6 6S9.8 12.3 8 14c-1.8-1.7-2.6-3.7-2.6-6S6.2 3.7 8 2z" />
    </>,
  );
}

/** Back: an arrow pointing left. */
export function BackIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <path d="M13 8H3" />
      <path d="M7 4L3 8l4 4" />
    </>,
  );
}

/** Forward: an arrow pointing right. */
export function ForwardIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <path d="M3 8h10" />
      <path d="M9 4l4 4-4 4" />
    </>,
  );
}

/** Open outside Corvi: an arrow leaving a box. */
export function ExternalIcon({ title }: { title: string }): JSX.Element {
  return strokeIcon(
    title,
    <>
      <path d="M12.5 9v4.5h-10v-10H7" />
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5L7.5 8.5" />
    </>,
  );
}

/** A design principle: a pillar the rest stands on. */
export function PrincipleIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M2.5 5L8 2.5 13.5 5z" />
      <path d="M5 7v5M8 7v5M11 7v5" />
      <path d="M2.5 13.5h11" />
    </svg>
  );
}

/** A design decision: a fork in the road, one way taken. */
export function DecisionIcon({ title }: { title: string }): JSX.Element {
  return (
    <svg
      {...size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M8 14V8.5L4 4.5" />
      <path d="M8 8.5l4-4" />
      <path d="M9.5 4.5H12V7" />
    </svg>
  );
}
