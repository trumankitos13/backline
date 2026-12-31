// When part of a load fails, the matching part of the last good load stays.

import type { LoadSection, PersistedData } from "./backend/types";
import type { Conversation } from "./types";

type Loaded = PersistedData & { missing?: LoadSection[] };

function keepConversations(
  previous: Conversation[],
  next: Conversation[],
  failed: ReadonlySet<LoadSection>,
): Conversation[] {
  const oneToOneFailed = failed.has("directMessages") || failed.has("savedMessages");
  const kept = previous.filter((conversation) => {
    if (conversation.kind === "group") return failed.has("groupChats");
    if (conversation.kind === "dm" && !failed.has("directMessages")) return false;
    // A chat started on this device has no kind until it is read back.
    return oneToOneFailed && !next.some((other) => (
      other.id === conversation.id || other.playerId === conversation.playerId
    ));
  });
  return [...next, ...kept];
}

/**
 * Fill the sections that failed in `next` from `previous`, which must belong to
 * the same account. `missing` lists the sections with nothing to fall back on.
 */
export function keepLoadedSections(
  previous: Loaded,
  next: PersistedData,
  failedSections: readonly LoadSection[],
): Loaded {
  if (failedSections.length === 0) return next;
  const failed = new Set(failedSections);
  const previousBookings = new Map(previous.bookings.map((booking) => [booking.id, booking]));
  const previousUnread = new Map(previous.conversations.map(({ id, unread }) => [id, unread]));

  let conversations = next.conversations;
  if (failed.has("readMarkers")) {
    conversations = conversations.map((conversation) => (
      conversation.kind === "dm"
        ? { ...conversation, unread: previousUnread.get(conversation.id) ?? 0 }
        : conversation
    ));
  }
  conversations = keepConversations(previous.conversations, conversations, failed);

  const hasUnreadCheckIns = failed.has("checkIns")
    && next.bookings.some((booking) => !previousBookings.has(booking.id));

  return {
    ...next,
    conversations,
    user: failed.has("availability") && next.user && previous.user
      ? {
          ...next.user,
          availableTonight: previous.user.availableTonight,
          availableUntil: previous.user.availableUntil,
        }
      : next.user,
    bookings: failed.has("checkIns")
      ? next.bookings.map((booking) => ({
          ...booking,
          checkIns: previousBookings.get(booking.id)?.checkIns,
        }))
      : next.bookings,
    following: failed.has("following") ? previous.following : next.following,
    notifications: failed.has("notifications") ? previous.notifications : next.notifications,
    notificationPreferences: failed.has("notificationPreferences")
      ? previous.notificationPreferences
      : next.notificationPreferences,
    likedPosts: failed.has("likes") ? previous.likedPosts : next.likedPosts,
    respondedSubPosts: failed.has("subResponses")
      ? previous.respondedSubPosts
      : next.respondedSubPosts,
    openings: failed.has("openings") ? previous.openings : next.openings,
    projects: failed.has("projects") ? previous.projects : next.projects,
    missing: failedSections.filter((section) => (
      previous.missing?.includes(section) || (section === "checkIns" && hasUnreadCheckIns)
    )),
  };
}
