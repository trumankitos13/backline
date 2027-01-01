// What people see when their account, or part of it, could not be loaded: a
// strip at the top of the shell while the rest works, a note where the missing
// part would be, and a full screen when there is nothing to show. All of the
// wording for failed loads lives in this file.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp, type LoadIssue } from "../lib/store";
import type { LoadSection } from "../lib/backend";
import { CloseIcon } from "./icons";
import { Button, Wordmark } from "./ui";

const DANGER_BOX =
  "rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-sm text-[var(--color-danger)]";

const SECTION_LABELS: Record<LoadSection, string> = {
  checkIns: "check-ins",
  directMessages: "messages",
  savedMessages: "messages",
  groupChats: "group chats",
  notifications: "alerts",
  players: "players",
  readMarkers: "unread counts",
  availability: "your availability",
  notificationPreferences: "alert settings",
  openings: "your openings",
  projects: "your projects",
  following: "follows",
  subResponses: "sub replies",
  likes: "likes",
};

/** "Check-ins and likes didn't load." Three or more parts aren't listed. */
function describeSections(sections: readonly LoadSection[]): string {
  const labels = [...new Set(sections.map((section) => SECTION_LABELS[section]))];
  if (labels.length > 2) return "Some things didn't load.";
  const text = labels.join(" and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)} didn't load.`;
}

function describeIssue(issue: LoadIssue): string {
  // The whole refresh failed, so what is on screen is from an earlier load.
  return issue.stale ? "Latest updates didn't load." : describeSections(issue.sections);
}

function useRetry(): { retrying: boolean; retry: () => Promise<void> } {
  const { api } = useApp();
  const [retrying, setRetrying] = useState(false);
  return {
    retrying,
    async retry() {
      setRetrying(true);
      await api.retryLoad();
      setRetrying(false);
    },
  };
}

function WarningIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-[1.25em] w-[1.25em] shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3.5 2.5 20h19L12 3.5Z" />
      <path d="M12 10v4.5M12 17.2v.1" />
    </svg>
  );
}

/** Top-of-shell notice while the app still works with what did load. */
export function LoadStrip() {
  const { loadIssue } = useApp();
  const { retrying, retry } = useRetry();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);

  const message = loadIssue ? describeIssue(loadIssue) : null;
  // A dismissed message stays away until a load succeeds or something else fails.
  if (dismissed !== null && dismissed !== message) setDismissed(null);
  const visible = message !== null && dismissed !== message;

  // The chat screens fill the viewport, so they need to know this height to
  // keep the message box above the tab bar (see --load-strip in their calc).
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof ResizeObserver === "undefined") return undefined;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => {
      root.style.setProperty("--load-strip", `${strip.offsetHeight}px`);
    });
    observer.observe(strip);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--load-strip");
    };
  }, [visible]);

  if (!visible) return null;
  return (
    <div ref={stripRef} className="px-[12px] pt-[max(env(safe-area-inset-top),12px)]">
      <div className={`flex flex-wrap items-center gap-x-2 py-1 pr-1 pl-3 ${DANGER_BOX}`}>
        <div role="alert" className="flex min-w-0 flex-1 basis-40 items-center gap-2 py-1">
          <WarningIcon />
          <p className="min-w-0">{message}</p>
        </div>
        <div className="ml-auto flex items-center">
          <Button
            type="button"
            variant="ghost"
            className="px-3 text-text-hi"
            disabled={retrying}
            onClick={() => void retry()}
          >
            {retrying ? "Trying…" : "Try again"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="min-w-[44px] px-0"
            aria-label="Dismiss"
            onClick={() => setDismissed(message)}
          >
            <CloseIcon size={18} />
          </Button>
        </div>
      </div>
    </div>
  );
}

/** True while the last load couldn't read `section`, even if older data shows. */
export function useDidNotLoad(section: LoadSection): boolean {
  const { state, loadIssue } = useApp();
  return Boolean(state.missing?.includes(section) || loadIssue?.sections.includes(section));
}

/** The inline "<Part> didn't load." box, with an optional line on what to do. */
export function LoadNote({
  id,
  sections,
  className = "",
  children = null,
}: {
  id?: string;
  sections: readonly LoadSection[];
  className?: string;
  children?: ReactNode;
}) {
  return (
    <p id={id} className={`flex items-center gap-2 px-3 py-2.5 ${DANGER_BOX} ${className}`}>
      <WarningIcon />
      <span className="min-w-0">
        {describeSections(sections)}
        {children && <> {children}</>}
      </span>
    </p>
  );
}

/**
 * Stands in for a part that has never loaded, so it isn't mistaken for an empty
 * one. Shows `children` (usually the empty state) when nothing is missing.
 */
export function NotLoaded({
  sections,
  className = "",
  children = null,
}: {
  sections: readonly LoadSection[];
  className?: string;
  children?: ReactNode;
}) {
  const { state } = useApp();
  const missing = sections.filter((section) => state.missing?.includes(section));
  if (missing.length === 0) return children;
  return <LoadNote sections={missing} className={className} />;
}

/** Full screen for when there is no account data to show at all. */
export function LoadFailed() {
  const { api } = useApp();
  const { retrying, retry } = useRetry();
  const [signingOut, setSigningOut] = useState(false);

  return (
    <main className="flex min-h-dvh bg-ink px-[24px] pt-[max(env(safe-area-inset-top),24px)] pb-[max(env(safe-area-inset-bottom),24px)] text-text-hi">
      <div className="m-auto flex w-full max-w-[320px] flex-col items-center gap-5">
        <Wordmark size={32} />
        <div role="alert" className={`flex w-full items-start gap-2.5 p-4 ${DANGER_BOX}`}>
          <WarningIcon />
          <div className="min-w-0">
            <h1 className="font-semibold text-text-hi">Couldn't load your account</h1>
            <p className="mt-1">Check your connection and try again.</p>
          </div>
        </div>
        <div className="flex w-full flex-col gap-2">
          <Button
            type="button"
            size="lg"
            className="w-full"
            disabled={retrying || signingOut}
            onClick={() => void retry()}
          >
            {retrying ? "Trying…" : "Try again"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            disabled={signingOut}
            onClick={() => {
              setSigningOut(true);
              void api.signOut().finally(() => setSigningOut(false));
            }}
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </div>
    </main>
  );
}
