import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bookingTables,
  CLOUD_ANON_KEY,
  CLOUD_URL,
  FakeCloud,
  MAYA,
  missingTable,
  serverError,
} from "../../test/fakeCloud";

vi.stubEnv("VITE_SUPABASE_URL", CLOUD_URL);
vi.stubEnv("VITE_SUPABASE_ANON_KEY", CLOUD_ANON_KEY);
const { supabase } = await import("../supabase");
const { supabaseBackend } = await import("./supabase");

let cloud: FakeCloud;

beforeEach(() => {
  cloud = new FakeCloud();
  cloud.tables = bookingTables();
  vi.stubGlobal("fetch", cloud.fetch);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  cloud.saveSession(MAYA);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const signingRejects = () => vi.spyOn(supabase.storage, "from").mockReturnValue({
  createSignedUrl: () => Promise.reject(new TypeError("Unexpected end of JSON input")),
  upload: () => Promise.resolve({ data: { path: "p" }, error: null }),
  remove: () => Promise.resolve({ data: [], error: null }),
} as unknown as ReturnType<typeof supabase.storage.from>);

describe("a check-in recording that can't be linked", () => {
  it("still loads the booking when the file is missing", async () => {
    cloud.fileMissing = true;

    const data = await supabaseBackend.load(MAYA);

    expect(data.user?.name).toBe("Maya Test");
    expect(data.bookings[0]?.checkIns?.[0]).toMatchObject({
      status: "submitted",
      recordingName: "take.mp4",
      recordingUrl: undefined,
    });
  });

  it("still loads the booking when the link request rejects", async () => {
    signingRejects();

    const data = await supabaseBackend.load(MAYA);

    expect(data.bookings[0]?.checkIns?.[0]?.recordingName).toBe("take.mp4");
    expect(data.bookings[0]?.checkIns?.[0]?.recordingUrl).toBeUndefined();
  });

  it("keeps a saved recording when only its link fails after submitting", async () => {
    signingRejects();

    const checkIn = await supabaseBackend.submitBookingCheckIn(
      MAYA,
      "bk-1",
      "ci-1",
      new File(["video"], "take.mp4", { type: "video/mp4" }),
    );

    expect(checkIn).toMatchObject({ status: "submitted", recordingName: "take.mp4" });
    expect(checkIn.recordingUrl).toBeUndefined();
  });

  it("keeps a saved review when only the recording link fails", async () => {
    cloud.fileMissing = true;

    const checkIn = await supabaseBackend.reviewBookingCheckIn(MAYA, "bk-1", "ci-1", "approved");

    expect(checkIn).toMatchObject({ id: "ci-1", recordingName: "take.mp4" });
    expect(checkIn.recordingUrl).toBeUndefined();
  });
});

describe("a read that fails during load", () => {
  it("names the check-ins as failed when their table is missing and loads the rest", async () => {
    cloud.broken.set("booking_check_ins", () => missingTable("booking_check_ins"));

    const data = await supabaseBackend.load(MAYA);

    expect(data.failed).toEqual(["checkIns"]);
    expect(data.bookings[0]).toMatchObject({ id: "bk-1", checkIns: undefined });
    expect(data.conversations[0]?.messages).toHaveLength(1);
  });

  it.each([
    ["player_availability", "availability"],
    ["follows", "following"],
    ["booking_check_ins", "checkIns"],
    ["conversations", "savedMessages"],
    ["messages", "savedMessages"],
    ["direct_conversations", "directMessages"],
    ["direct_messages", "directMessages"],
    ["direct_conversation_reads", "readMarkers"],
    ["notifications", "notifications"],
    ["notification_preferences", "notificationPreferences"],
    ["liked_posts", "likes"],
    ["responded_sub_posts", "subResponses"],
    ["openings", "openings"],
    ["user_projects", "projects"],
    ["group_conversations", "groupChats"],
  ])("loads without %s and reports %s", async (table, section) => {
    cloud.broken.set(table, serverError);

    const data = await supabaseBackend.load(MAYA);

    expect(data.user?.name).toBe("Maya Test");
    expect(data.failed).toEqual([section]);
  });

  it("rejects when the profile can't be read", async () => {
    cloud.profileBroken = true;
    await expect(supabaseBackend.load(MAYA)).rejects.toThrow("load profile");
  });

  it("rejects when the bookings can't be read", async () => {
    cloud.broken.set("bookings", serverError);
    await expect(supabaseBackend.load(MAYA)).rejects.toThrow("load bookings");
  });

  it("rejects instead of returning an empty account when the session is unusable", async () => {
    localStorage.clear();
    await expect(supabaseBackend.load(MAYA)).rejects.toThrow("no active session");
  });
});

describe("getSession", () => {
  const failWith = (error: Error) => vi.spyOn(supabase.auth, "getSession").mockResolvedValue(
    { data: { session: null }, error } as Awaited<ReturnType<typeof supabase.auth.getSession>>,
  );

  it("rejects when the auth server can't be reached", async () => {
    failWith(new AuthRetryableFetchError("fetch failed", 0));
    await expect(supabaseBackend.getSession()).rejects.toThrow("check session");
  });

  it("counts a session that can't be refreshed any more as signed out", async () => {
    failWith(new Error("Invalid Refresh Token: Refresh Token Not Found"));
    await expect(supabaseBackend.getSession()).resolves.toBeNull();
  });
});
