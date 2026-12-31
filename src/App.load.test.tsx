// The real App, store and client against a fake server: what someone sees when
// part or all of their account fails to load.

import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { act, render, screen, waitFor } from "@testing-library/react";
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

beforeEach(() => {
  cloud = new FakeCloud();
  cloud.tables = bookingTables();
  vi.stubGlobal("fetch", cloud.fetch);
  vi.stubGlobal("scrollTo", vi.fn());
  Element.prototype.scrollTo = vi.fn() as typeof Element.prototype.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  notifyChange = () => undefined;
  const channel = {
    unsubscribe: () => Promise.resolve("ok" as const),
    teardown: () => undefined,
    on: (_type: string, _filter: unknown, onChange: () => void) => {
      notifyChange = onChange;
      return channel;
    },
    subscribe: () => channel,
  };
  vi.spyOn(supabase, "channel").mockReturnValue(
    channel as unknown as ReturnType<typeof supabase.channel>,
  );
  vi.spyOn(supabase, "removeChannel").mockResolvedValue("ok");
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

async function signInThroughTheForm() {
  const user = userEvent.setup();
  open("/welcome");
  await user.click((await screen.findAllByRole("button", { name: /sign in/i }))[0]!);
  const email = await screen.findByPlaceholderText("you@band.com");
  const toggle = screen.queryByPlaceholderText("Ray Delgado")
    ? screen.getAllByRole("button", { name: "Sign in" }).at(-1)
    : undefined;
  if (toggle) await user.click(toggle);
  await user.type(email, MAYA.email);
  await user.type(screen.getByPlaceholderText("At least 6 characters"), "password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  return user;
}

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
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", class {});
    const registration = {
      pushManager: { getSubscription: () => Promise.resolve({ endpoint: "https://push.example.test/1" }) },
    };
    vi.stubGlobal("navigator", Object.create(navigator, {
      serviceWorker: {
        value: {
          ready: Promise.resolve(registration),
          register: () => Promise.resolve(registration),
          getRegistration: () => Promise.resolve(registration),
        },
      },
    }));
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
