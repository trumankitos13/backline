// The real App, store and client against a fake server: what someone sees when
// part or all of their account fails to load.

import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bookingTables,
  CLOUD_ANON_KEY,
  CLOUD_URL,
  FakeCloud,
  MAYA,
  missingTable,
  SAM,
  serverError,
  THEO_ID,
} from "./test/fakeCloud";

vi.stubEnv("VITE_SUPABASE_URL", CLOUD_URL);
vi.stubEnv("VITE_SUPABASE_ANON_KEY", CLOUD_ANON_KEY);
const { supabase } = await import("./lib/supabase");
const { AppProvider } = await import("./lib/store");
const { default: App } = await import("./App");

const FAILED_TITLE = "Couldn't load your account";
const CHECK_INS_FAILED = "Check-ins didn't load.";

let cloud: FakeCloud;
/** what the server calls when one of the account's rows changes */
let notifyChange: () => void;

/** Live updates need a socket, so each client gets a channel that does nothing. */
function withoutLiveUpdates(client: typeof supabase) {
  const channel = {
    unsubscribe: () => Promise.resolve("ok" as const),
    teardown: () => undefined,
    on: (_type: string, _filter: unknown, onChange: () => void) => {
      notifyChange = onChange;
      return channel;
    },
    subscribe: () => channel,
  };
  vi.spyOn(client, "channel").mockReturnValue(
    channel as unknown as ReturnType<typeof supabase.channel>,
  );
  vi.spyOn(client, "removeChannel").mockResolvedValue("ok");
}

beforeEach(() => {
  cloud = new FakeCloud();
  cloud.tables = bookingTables();
  vi.stubGlobal("fetch", cloud.fetch);
  vi.stubGlobal("scrollTo", vi.fn());
  Element.prototype.scrollTo = vi.fn() as typeof Element.prototype.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  notifyChange = () => undefined;
  withoutLiveUpdates(supabase);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function open(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppProvider>
        <App />
      </AppProvider>
    </MemoryRouter>,
  );
}

type Tab = ReturnType<typeof within>;

/** The app as a second tab runs it: its own code and client, the same browser. */
async function openInNewTab(path: string): Promise<Tab> {
  vi.resetModules();
  const client = await import("./lib/supabase");
  const store = await import("./lib/store");
  const { default: NewApp } = await import("./App");
  withoutLiveUpdates(client.supabase);
  const { container } = render(
    <MemoryRouter initialEntries={[path]}>
      <store.AppProvider>
        <NewApp />
      </store.AppProvider>
    </MemoryRouter>,
  );
  return within(container);
}

async function signInOnThisScreen(address: string, tab: Tab = screen) {
  const user = userEvent.setup();
  await user.click((await tab.findAllByRole("button", { name: /sign in/i }))[0]!);
  const email = await tab.findByPlaceholderText("you@band.com");
  const toggle = tab.queryByPlaceholderText("Ray Delgado")
    ? tab.getAllByRole("button", { name: "Sign in" }).at(-1)
    : undefined;
  if (toggle) await user.click(toggle);
  await user.type(email, address);
  await user.type(tab.getByPlaceholderText("At least 6 characters"), "password");
  await user.click(tab.getByRole("button", { name: "Sign in" }));
  return user;
}

async function signInThroughTheForm() {
  open("/welcome");
  return signInOnThisScreen(MAYA.email);
}

/** Waits on the app's own clock, so a long wait doesn't slow the test down. */
async function pass(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** A browser that gets alerts; returns what it does when it stops them. */
function browserWithAlerts() {
  const unsubscribe = vi.fn(() => Promise.resolve(true));
  const registration = {
    pushManager: {
      getSubscription: () => Promise.resolve({ endpoint: "https://push.example.test/1", unsubscribe }),
    },
  };
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", class {});
  vi.stubGlobal("navigator", Object.create(navigator, {
    serviceWorker: {
      value: {
        ready: Promise.resolve(registration),
        register: () => Promise.resolve(registration),
        getRegistration: () => Promise.resolve(registration),
      },
    },
  }));
  return unsubscribe;
}

const removedAlerts = () => cloud.writes.filter(({ path }) => path.includes("push_subscription"));

const savedAccount = () => {
  const saved = localStorage.getItem("sb-backline-auth-token");
  return saved ? (JSON.parse(saved) as { user: { email: string } }).user.email : null;
};

async function serverReportsAChange() {
  await act(async () => {
    notifyChange();
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
}

describe("opening the app when an optional part fails", () => {
  it("opens without the check-ins table and says what is missing", async () => {
    cloud.broken.set("booking_check_ins", () => missingTable("booking_check_ins"));
    cloud.saveSession(MAYA);
    open("/messages/dm-1");

    expect(await screen.findByRole("alert")).toHaveTextContent(CHECK_INS_FAILED);
    expect(screen.getByText("Saturday set")).toBeInTheDocument();
    // once in the strip, once on the booking they belong to
    expect(screen.getAllByText(CHECK_INS_FAILED)).toHaveLength(2);
    expect(screen.queryByText("Loading Backline…")).not.toBeInTheDocument();
  });

  it("finishes signing in without the check-ins table", async () => {
    cloud.broken.set("booking_check_ins", () => missingTable("booking_check_ins"));
    await signInThroughTheForm();

    expect(await screen.findByRole("alert")).toHaveTextContent(CHECK_INS_FAILED);
    expect(screen.queryByPlaceholderText("At least 6 characters")).not.toBeInTheDocument();
  });

  it("clears the message once trying again works", async () => {
    cloud.broken.set("booking_check_ins", () => missingTable("booking_check_ins"));
    cloud.saveSession(MAYA);
    open("/messages/dm-1");
    const retry = await screen.findByRole("button", { name: "Try again" });

    cloud.broken.clear();
    await userEvent.click(retry);

    expect(await screen.findByText("Play the bridge.")).toBeInTheDocument();
    expect(screen.queryByText(CHECK_INS_FAILED)).not.toBeInTheDocument();
  });

  it("keeps the note on the booking after the strip is dismissed", async () => {
    cloud.broken.set("booking_check_ins", serverError);
    cloud.saveSession(MAYA);
    open("/messages/dm-1");
    await userEvent.click(await screen.findByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText(CHECK_INS_FAILED)).toBeInTheDocument();
  });

  it("names two failed parts and sums up more", async () => {
    cloud.broken.set("booking_check_ins", serverError);
    cloud.broken.set("liked_posts", serverError);
    cloud.saveSession(MAYA);
    const { unmount } = open("/profile");
    expect(await screen.findByRole("alert")).toHaveTextContent("Check-ins and likes didn't load.");
    unmount();

    cloud.broken.set("follows", serverError);
    open("/profile");
    expect(await screen.findByRole("alert")).toHaveTextContent("Some things didn't load.");
    expect(screen.getByText("Follows didn't load.")).toBeInTheDocument();
    expect(screen.queryByText("Not following anyone yet")).not.toBeInTheDocument();
  });

  it("doesn't call unread chats or alerts empty", async () => {
    cloud.broken.set("direct_messages", serverError);
    cloud.broken.set("notifications", serverError);
    cloud.saveSession(MAYA);
    const { unmount } = open("/messages");
    expect(await screen.findAllByText("Messages and alerts didn't load.")).toHaveLength(1);
    expect(screen.getByText("Messages didn't load.")).toBeInTheDocument();
    expect(screen.queryByText("No conversations yet")).not.toBeInTheDocument();
    unmount();

    open("/notifications");
    expect(await screen.findByText("Alerts didn't load.")).toBeInTheDocument();
    expect(screen.queryByText("All quiet")).not.toBeInTheDocument();
  });

  it("doesn't count a group's members when its project didn't load", async () => {
    cloud.tables.group_conversations = [{
      data: { id: "g-1", kind: "group", title: "Saturday pickup", bandId: "p-1", messages: [], unread: 0 },
    }];
    cloud.tables.user_projects = [{
      data: {
        id: "p-1",
        scene: "austin",
        name: "Saturday pickup",
        kind: "project",
        members: [{ playerId: "me", role: "Guitar" }, { playerId: THEO_ID, role: "Drums" }],
        openSlots: [],
        genres: [],
        eventIds: [],
        followers: 0,
        seed: 1,
      },
    }];
    cloud.saveSession(MAYA);
    const { unmount } = open("/messages/g-1");
    expect(await screen.findByText(/2 in the group/)).toBeInTheDocument();
    expect(screen.getByText("· Pickup project")).toBeInTheDocument();
    unmount();

    cloud.broken.set("user_projects", serverError);
    open("/messages/g-1");
    // Without the count there is nothing for the dot to separate.
    expect(await screen.findByText("Pickup project")).toBeInTheDocument();
    expect(screen.queryByText(/in the group/)).not.toBeInTheDocument();
  });

  it("doesn't offer default alert settings for changing when the saved ones didn't load", async () => {
    browserWithAlerts();
    cloud.saveSession(MAYA);
    const { unmount } = open("/notifications");
    expect(await screen.findByText("Urgent alerts")).toBeInTheDocument();
    unmount();

    cloud.broken.set("notification_preferences", serverError);
    open("/notifications");
    // Once in the strip and once where the settings go.
    await waitFor(() => expect(screen.getAllByText("Alert settings didn't load.")).toHaveLength(2));
    expect(screen.queryByText("Urgent alerts")).not.toBeInTheDocument();
  });

  it("shows a recording that can't be played as unavailable", async () => {
    cloud.fileMissing = true;
    cloud.saveSession(MAYA);
    open("/messages/dm-1");

    expect(await screen.findByText("Recording unavailable.")).toBeInTheDocument();
    expect(screen.getByText(/"take\.mp4" was sent/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("opening the app when a required part fails", () => {
  it("offers a retry that loads the account", async () => {
    cloud.profileBroken = true;
    cloud.saveSession(MAYA);
    open("/messages");
    expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();

    cloud.profileBroken = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Theo Example")).toBeInTheDocument();
    expect(screen.queryByText(FAILED_TITLE)).not.toBeInTheDocument();
  });

  it("shows the failure after signing in, with a way out", async () => {
    cloud.broken.set("bookings", serverError);
    const user = await signInThroughTheForm();
    expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(screen.queryByText(FAILED_TITLE)).not.toBeInTheDocument());
    expect(screen.queryByText("Loading Backline…")).not.toBeInTheDocument();
    expect(screen.getByText("Your drummer bailed.", { exact: false })).toBeInTheDocument();
  });

  it("signs out on this device even when the server can't be reached", async () => {
    cloud.broken.set("bookings", serverError);
    cloud.signOutBroken = true;
    cloud.saveSession(MAYA);
    const { unmount } = open("/messages");
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(await screen.findByText("Your drummer bailed.", { exact: false })).toBeInTheDocument();
    unmount();

    cloud.broken.clear();
    open("/messages");
    expect(await screen.findByText("Your drummer bailed.", { exact: false })).toBeInTheDocument();
  });

  it("stops waiting for a load that never answers", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      cloud.neverAnswers = true;
      cloud.saveSession(MAYA);
      open("/messages");
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(screen.getByText("Loading Backline…")).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(1_500));
      expect(screen.getByText(FAILED_TITLE)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
    cloud.neverAnswers = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Theo Example")).toBeInTheDocument();
  });

  it("shows the failure when the saved session can't be checked", async () => {
    cloud.saveSession(MAYA);
    const check = vi.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: null },
      error: new AuthRetryableFetchError("fetch failed", 0),
    });
    open("/messages");
    expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();

    check.mockRestore();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Theo Example")).toBeInTheDocument();
  });
});

describe("a refresh that fails while the app is open", () => {
  it("keeps the check-ins already on screen when only they fail", async () => {
    cloud.saveSession(MAYA);
    open("/messages/dm-1");
    await screen.findByText("Play the bridge.");

    cloud.broken.set("booking_check_ins", serverError);
    await serverReportsAChange();

    expect(await screen.findByRole("alert")).toHaveTextContent(CHECK_INS_FAILED);
    expect(screen.getByText("Play the bridge.")).toBeInTheDocument();
  });

  it("keeps everything on screen when the bookings fail, then catches up", async () => {
    cloud.saveSession(MAYA);
    open("/messages/dm-1");
    await screen.findByText("Play the bridge.");

    cloud.broken.set("bookings", serverError);
    await serverReportsAChange();
    expect(await screen.findByText("Latest updates didn't load.")).toBeInTheDocument();
    expect(screen.getByText("Play the bridge.")).toBeInTheDocument();

    cloud.broken.clear();
    await serverReportsAChange();
    await waitFor(() => expect(screen.queryByText("Latest updates didn't load.")).not.toBeInTheDocument());
    expect(screen.getByText("Play the bridge.")).toBeInTheDocument();
  });

  it("never shows one account's data to the next when its load fails", async () => {
    cloud.saveSession(MAYA);
    open("/messages");
    await screen.findByText("Theo Example");

    cloud.profileBroken = true;
    await act(async () => {
      await supabase.auth.signInWithPassword({ email: SAM.email, password: "password" });
    });

    expect(await screen.findByText(FAILED_TITLE)).toBeInTheDocument();
    expect(screen.queryByText("Theo Example")).not.toBeInTheDocument();
  });
});

describe("opening the app when an optional part never answers", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    cloud.saveSession(MAYA);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const table = (name: string) => (url: URL) => url.pathname === `/rest/v1/${name}`;

  it.each([
    ["liked_posts", "Likes didn't load."],
    ["booking_check_ins", CHECK_INS_FAILED],
    ["player_availability", "Your availability didn't load."],
    ["follows", "Follows didn't load."],
    ["conversations", "Messages didn't load."],
    ["messages", "Messages didn't load."],
    ["direct_conversations", "Messages didn't load."],
    ["direct_messages", "Messages didn't load."],
    ["direct_conversation_reads", "Unread counts didn't load."],
    ["notifications", "Alerts didn't load."],
    ["notification_preferences", "Alert settings didn't load."],
    ["responded_sub_posts", "Sub replies didn't load."],
    ["openings", "Your openings didn't load."],
    ["user_projects", "Your projects didn't load."],
    ["group_conversations", "Group chats didn't load."],
  ])("opens without %s and says so", async (name, message) => {
    cloud.hold = table(name);
    open("/profile");
    await pass(7_000);

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("Loading Backline…")).not.toBeInTheDocument();
    expect(screen.queryByText(FAILED_TITLE)).not.toBeInTheDocument();
  });

  it("opens without the player list and says so", async () => {
    cloud.hold = (url) => table("profiles")(url) && url.searchParams.has("scene");
    open("/messages");
    await pass(7_000);

    expect(screen.getByRole("alert")).toHaveTextContent("Players didn't load.");
  });

  it("lists the players without waiting for who is free tonight", async () => {
    cloud.hold = table("rpc/list_available_players");
    open("/messages");
    await pass(7_000);

    expect(screen.getByText("Theo Example")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the booking without waiting for its recording", async () => {
    cloud.hold = (url) => url.pathname.includes("/object/sign/");
    open("/messages/dm-1");
    await pass(7_000);

    expect(screen.getByText("Saturday set")).toBeInTheDocument();
    expect(screen.getByText("Recording unavailable.")).toBeInTheDocument();
  });

  it("still opens in time when every optional part is slow in turn", async () => {
    // Another scene, so its player list is only asked for after everything else.
    cloud.profiles[0]!.scene = "nashville";
    cloud.hold = (url) => url.pathname.includes("/object/sign/")
      || table("liked_posts")(url)
      || (table("profiles")(url) && url.searchParams.has("scene"));
    open("/messages/dm-1");
    await pass(14_500);

    expect(screen.getByRole("alert")).toHaveTextContent("Likes and players didn't load.");
    expect(screen.queryByText(FAILED_TITLE)).not.toBeInTheDocument();
  });
});

describe("sending an offer while check-ins didn't load", () => {
  const box = () => screen.getByRole("checkbox", { name: /Require progress check-ins/i });
  const inAWeek = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  async function openTheSheet() {
    cloud.saveSession(MAYA);
    open("/messages/dm-1");
    await userEvent.click(await screen.findByRole("button", { name: "Book" }));
    fireEvent.change(await screen.findByLabelText("Gig date"), { target: { value: inAWeek() } });
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "250" } });
  }

  async function expectAPlainOfferToBeSent() {
    await userEvent.click(screen.getByRole("button", { name: "Send offer" }));
    // the offer, its note, and the message that shows the offer in the chat
    await waitFor(() => expect(
      cloud.writes.filter(({ path }) => path === "direct_messages"),
    ).toHaveLength(2));
    const paths = cloud.writes.map(({ path }) => path);
    expect(paths).toContain("bookings");
    expect(paths).not.toContain("rpc/create_booking_offer_with_check_ins");
    const bookingId = (JSON.parse(
      cloud.writes.find(({ path }) => path === "bookings")!.body,
    ) as { id: string }).id;
    expect(cloud.writes.at(-1)!.body).toContain(bookingId);
  }

  it("turns the option off, says why, and still sends the offer", async () => {
    cloud.broken.set("booking_check_ins", () => missingTable("booking_check_ins"));
    await openTheSheet();

    expect(box()).toBeDisabled();
    expect(box()).toHaveAccessibleDescription(
      "Check-ins didn't load. You can still send this offer without them.",
    );
    await expectAPlainOfferToBeSent();
    // The strip and the older booking; the new offer is known to have none.
    expect(screen.getAllByText(CHECK_INS_FAILED)).toHaveLength(2);
  });

  it("leaves check-ins out when the box was ticked before they failed", async () => {
    await openTheSheet();
    await userEvent.click(box());
    expect(screen.getByLabelText("Check-in 1 request")).toBeInTheDocument();

    cloud.broken.set("booking_check_ins", () => missingTable("booking_check_ins"));
    await serverReportsAChange();
    await waitFor(() => expect(box()).toBeDisabled());

    expect(box()).not.toBeChecked();
    expect(screen.queryByLabelText("Check-in 1 request")).not.toBeInTheDocument();
    await expectAPlainOfferToBeSent();
  });

  it("offers the option again, as it was, once check-ins load", async () => {
    await openTheSheet();
    await userEvent.click(box());
    cloud.broken.set("booking_check_ins", serverError);
    await serverReportsAChange();
    await waitFor(() => expect(box()).toBeDisabled());

    cloud.broken.clear();
    await serverReportsAChange();
    await waitFor(() => expect(box()).toBeEnabled());
    expect(box()).toBeChecked();
    expect(screen.getByLabelText("Check-in 1 request")).toBeInTheDocument();
  });
});

describe("signing out", () => {
  const WELCOME = "Your drummer bailed.";
  const onWelcome = () => screen.findByText(WELCOME, { exact: false });
  const signOutButton = () => screen.findByRole("button", { name: "Sign out" });
  const loggingOut = (url: URL) => url.pathname === "/auth/v1/logout";

  function sessionCheckFails() {
    vi.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: null },
      error: new AuthRetryableFetchError("fetch failed", 0),
    });
  }

  it("stops this browser's alerts when the account is known", async () => {
    const unsubscribe = browserWithAlerts();
    cloud.broken.set("bookings", serverError);
    cloud.saveSession(MAYA);
    open("/messages");
    await userEvent.click(await signOutButton());

    expect(await onWelcome()).toBeInTheDocument();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(removedAlerts()).toHaveLength(1);
  });

  it("stops this browser's alerts when the saved session couldn't be checked", async () => {
    const unsubscribe = browserWithAlerts();
    sessionCheckFails();
    cloud.saveSession(MAYA);
    open("/messages");
    await userEvent.click(await signOutButton());

    expect(await onWelcome()).toBeInTheDocument();
    expect(unsubscribe).toHaveBeenCalledOnce();
    // Whose alerts they were isn't known, so nothing is asked of the server.
    expect(removedAlerts()).toHaveLength(0);
    expect(savedAccount()).toBeNull();
  });

  it("stops this browser's alerts with no connection at all", async () => {
    const unsubscribe = browserWithAlerts();
    sessionCheckFails();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    cloud.saveSession(MAYA);
    open("/messages");
    await userEvent.click(await signOutButton());

    expect(await onWelcome()).toBeInTheDocument();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(savedAccount()).toBeNull();
  });

  it("finishes when the browser never answers about its alerts", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const unsubscribe = browserWithAlerts();
      unsubscribe.mockReturnValue(new Promise(() => undefined));
      sessionCheckFails();
      cloud.saveSession(MAYA);
      open("/messages");
      fireEvent.click(await signOutButton());
      await pass(4_500);

      expect(await onWelcome()).toBeInTheDocument();
      expect(unsubscribe).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the next person signed in when the server answers late", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      cloud.hold = loggingOut;
      cloud.broken.set("bookings", serverError);
      cloud.saveSession(MAYA);
      open("/messages");
      fireEvent.click(await signOutButton());
      await pass(4_500);
      expect(await onWelcome()).toBeInTheDocument();
      expect(savedAccount()).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    cloud.broken.clear();
    await signInOnThisScreen(SAM.email);
    await waitFor(() => expect(savedAccount()).toBe(SAM.email));
    await waitFor(() => expect(screen.queryByText(WELCOME, { exact: false })).not.toBeInTheDocument());

    await act(async () => {
      cloud.answerHeld();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(savedAccount()).toBe(SAM.email);
    expect(screen.queryByText(WELCOME, { exact: false })).not.toBeInTheDocument();
  });
});

describe("signing out with other tabs open or storage blocked", () => {
  const WELCOME = "Your drummer bailed.";
  const loggingOut = (url: URL) => url.pathname === "/auth/v1/logout";
  let storage: PropertyDescriptor | undefined;

  const servers: Array<[string, () => void]> = [
    ["the server answers", () => undefined],
    ["the server is slow", () => { cloud.hold = loggingOut; }],
    ["there is no connection", () => {
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    }],
  ];

  function blockStorage() {
    storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => { throw new DOMException("Access is denied", "SecurityError"); },
    });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  // Before the shared cleanup, which needs storage.
  function unblockStorage() {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    storage = undefined;
  }

  async function signOutIn(tab: Tab) {
    const button = await tab.findByRole("button", { name: "Sign out" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(button);
    await pass(4_500);
    vi.useRealTimers();
  }

  async function expectSignedOut(tab: Tab) {
    expect(await tab.findByText(WELCOME, { exact: false })).toBeInTheDocument();
    // Coming back to a tab makes the client look for its session again.
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(tab.getByText(WELCOME, { exact: false })).toBeInTheDocument();
    expect(tab.queryByText("Theo Example")).not.toBeInTheDocument();
  }

  it.each(servers)("signs out the other open tabs when %s", async (_when, setUp) => {
    cloud.saveSession(MAYA);
    const first = await openInNewTab("/profile");
    const second = await openInNewTab("/messages");
    expect(await second.findByText("Theo Example")).toBeInTheDocument();

    setUp();
    await signOutIn(first);

    await expectSignedOut(first);
    await expectSignedOut(second);
  });

  it.each(servers)("signs out with storage blocked when %s", async (_when, setUp) => {
    blockStorage();
    try {
      const tab = await openInNewTab("/welcome");
      await signInOnThisScreen(MAYA.email, tab);
      const user = userEvent.setup();
      await user.click((await tab.findAllByRole("link", { name: /profile|you/i }))[0]!);

      setUp();
      await signOutIn(tab);

      await expectSignedOut(tab);
    } finally {
      unblockStorage();
    }
  });

  it.each(servers)("signs out the other open tabs with storage blocked when %s", async (_when, setUp) => {
    blockStorage();
    try {
      const first = await openInNewTab("/profile");
      await signInOnThisScreen(MAYA.email, first);
      await first.findAllByRole("link", { name: /profile|you/i });
      const second = await openInNewTab("/messages");
      await signInOnThisScreen(MAYA.email, second);
      expect(await second.findByText("Theo Example")).toBeInTheDocument();
      await userEvent.click((await first.findAllByRole("link", { name: /profile|you/i }))[0]!);

      setUp();
      await signOutIn(first);

      await expectSignedOut(first);
      await expectSignedOut(second);
    } finally {
      unblockStorage();
    }
  });
});

describe("changing scene", () => {
  const NOT_SAVED = "Your new scene didn't save, so nothing changed. Try again.";
  const menu = () => screen.findByRole("combobox", { name: "Scene" });
  const playersOf = (scene: string) => (url: URL) => (
    url.pathname === "/rest/v1/profiles" && url.searchParams.get("scene") === `eq.${scene}`
  );
  const savedScene = () => cloud.profiles[0]!.scene;

  async function openProfile() {
    cloud.tables.user_projects = [{
      data: {
        id: "p-1",
        scene: "austin",
        name: "Saturday pickup",
        kind: "project",
        members: [{ playerId: "me", role: "Guitar" }],
        openSlots: [],
        genres: [],
        eventIds: [],
        followers: 0,
        seed: 1,
      },
    }];
    cloud.saveSession(MAYA);
    open("/profile");
    expect(await menu()).toHaveValue("austin");
  }

  it("saves the new scene when its player list never arrives", async () => {
    await openProfile();
    cloud.hold = playersOf("nashville");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.change(await menu(), { target: { value: "nashville" } });
      await pass(1_000);
      expect(savedScene()).toBe("nashville");

      await pass(6_500);
      expect(await menu()).toHaveValue("nashville");
      expect(await menu()).toBeEnabled();
      expect(screen.getByRole("alert")).toHaveTextContent("Players didn't load.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves the new scene when its player list fails", async () => {
    await openProfile();
    const answer = cloud.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => (
      playersOf("nashville")(new URL(String(input))) ? Promise.resolve(serverError()) : answer(input, init)
    ));
    await userEvent.selectOptions(await menu(), "nashville");

    await waitFor(() => expect(savedScene()).toBe("nashville"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Players didn't load."), { timeout: 8_000 });
    expect(await menu()).toHaveValue("nashville");
  }, 12_000);

  it("says so when the new scene can't be saved, and keeps everything as it was", async () => {
    await openProfile();
    cloud.profileBroken = true;
    await userEvent.selectOptions(await menu(), "nashville");

    expect(await screen.findByText(NOT_SAVED)).toHaveAttribute("role", "alert");
    expect(await menu()).toHaveValue("austin");
    expect(screen.getByText("Saturday pickup")).toBeInTheDocument();

    cloud.profileBroken = false;
    await userEvent.selectOptions(await menu(), "nashville");
    await waitFor(() => expect(savedScene()).toBe("nashville"));
    await waitFor(async () => expect(await menu()).toBeEnabled());
    expect(await menu()).toHaveValue("nashville");
    expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
  });
});
