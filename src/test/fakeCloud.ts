// A stand-in for the hosted project, one level below supabase-js: it answers
// fetch with the response shapes the real services send, so tests run the real
// client. All of the data is made up.

export const CLOUD_URL = "http://backline.test";
export const CLOUD_ANON_KEY = "public-anon-key";
const SESSION_KEY = "sb-backline-auth-token";

type Row = Record<string, unknown>;

export interface FakeAccount {
  id: string;
  email: string;
}

export const MAYA: FakeAccount = { id: "00000000-0000-4000-8000-00000000000a", email: "maya@example.test" };
export const SAM: FakeAccount = { id: "00000000-0000-4000-8000-00000000000b", email: "sam@example.test" };
/** the player Maya booked */
export const THEO_ID = "00000000-0000-4000-8000-00000000000c";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export const serverError = () => json(500, {
  code: "XX000",
  details: null,
  hint: null,
  message: "internal error",
});

/** What PostgREST answers for a table it doesn't know. */
export const missingTable = (table: string) => json(404, {
  code: "PGRST205",
  details: null,
  hint: null,
  message: `Could not find the table 'public.${table}' in the schema cache`,
});

/** What Storage answers when a file can't be signed because it isn't there. */
export const missingFile = () => json(400, {
  statusCode: "404",
  error: "not_found",
  message: "Object not found",
});

function profile(id: string, name: string, handle: string): Row {
  return {
    id,
    name,
    handle,
    scene: "austin",
    neighborhood: "East Austin",
    instruments: ["guitar"],
    genres: [],
    gear: [],
    availability: [],
    reels: [],
    created_at: "2026-07-01T00:00:00.000Z",
  };
}

export function bookingTables(): Record<string, Row[]> {
  return {
    bookings: [{
      id: "bk-1",
      user_id: MAYA.id,
      musician_id: THEO_ID,
      musician_user_id: THEO_ID,
      gig_title: "Saturday set",
      venue_name: "The Test Room",
      date: "Sat Aug 8",
      time: "9:00 PM",
      amount: 250,
      status: "accepted",
      created_at: "2026-08-01T00:00:00.000Z",
    }],
    booking_check_ins: [{
      id: "ci-1",
      booking_id: "bk-1",
      due_at: "2026-08-07T23:00:00.000Z",
      request: "Play the bridge.",
      status: "submitted",
      recording_path: "bk-1/ci-1/take.mp4",
      recording_name: "take.mp4",
      submitted_at: "2026-08-07T00:00:00.000Z",
      review_note: null,
    }],
    direct_conversations: [{
      id: "dm-1",
      participant_a: MAYA.id,
      participant_b: THEO_ID,
      updated_at: "2026-08-01T00:00:00.000Z",
    }],
    direct_messages: [{
      id: "msg-1",
      conversation_id: "dm-1",
      sender_id: MAYA.id,
      body: null,
      booking_id: "bk-1",
      created_at: "2026-08-01T00:00:00.000Z",
    }],
  };
}

export class FakeCloud {
  tables: Record<string, Row[]> = {};
  profiles: Row[] = [
    profile(MAYA.id, "Maya Test", "mayatest"),
    profile(SAM.id, "Sam Sample", "samsample"),
    profile(THEO_ID, "Theo Example", "theoexample"),
  ];
  /** responses to send instead of the table's rows */
  readonly broken = new Map<string, () => Response>();
  /** fails only the signed-in account's own profile, not the player list */
  profileBroken = false;
  fileMissing = false;
  signOutBroken = false;
  /** table reads hang, as on a connection that is up but going nowhere */
  neverAnswers = false;
  /** picks the requests that get no answer until `answerHeld` */
  hold: (url: URL) => boolean = () => false;
  private readonly held: Array<() => void> = [];
  /** everything sent to change data, in order */
  readonly writes: Array<{ method: string; path: string; body: string }> = [];

  /** Put a signed-in session where the client looks for it on startup. */
  saveSession(account: FakeAccount): void {
    localStorage.setItem(SESSION_KEY, JSON.stringify(this.session(account)));
  }

  /** Send the answers that were held back, however late they are by now. */
  answerHeld(): void {
    this.hold = () => false;
    for (const answer of this.held.splice(0)) answer();
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== CLOUD_URL) throw new Error(`Unexpected request to ${url.origin}`);
    if (request.method !== "GET" && url.pathname.startsWith("/rest/v1/")) {
      this.writes.push({
        method: request.method,
        path: url.pathname.replace("/rest/v1/", ""),
        body: await request.clone().text(),
      });
    }
    if (this.hold(url)) {
      await new Promise<void>((resolve, reject) => {
        this.held.push(resolve);
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
    if (url.pathname === "/auth/v1/token") {
      const { email } = await request.json() as { email: string };
      return json(200, this.session(email === SAM.email ? SAM : MAYA));
    }
    if (url.pathname === "/auth/v1/logout") {
      return this.signOutBroken ? serverError() : new Response(null, { status: 204 });
    }
    if (url.pathname.startsWith("/storage/v1/object/sign/")) {
      if (this.fileMissing) return missingFile();
      return json(200, { signedURL: `${url.pathname.replace("/storage/v1", "")}?token=t` });
    }
    if (url.pathname.startsWith("/storage/v1/object/")) return json(200, { Id: "1", Key: "k" });
    if (url.pathname.startsWith("/rest/v1/rpc/")) return json(200, []);
    if (this.neverAnswers) return new Promise<Response>(() => undefined);
    return this.readTable(request, url);
  };

  private async readTable(request: Request, url: URL): Promise<Response> {
    const table = url.pathname.replace("/rest/v1/", "");
    const own = url.searchParams.get("id")?.replace("eq.", "");
    if (table === "profiles" && own && this.profileBroken) return serverError();
    const broken = this.broken.get(table);
    if (broken) return broken();

    if (table === "profiles" && own && request.method === "PATCH") {
      Object.assign(this.profiles.find((row) => row.id === own) ?? {}, await request.json());
      return new Response(null, { status: 204 });
    }

    const account = request.headers.get("authorization")?.replace("Bearer token-for-", "");
    // Row rules: a request without an account's token sees nothing, not an error.
    let rows = account?.startsWith("0000") ? this.tables[table] ?? [] : [];
    if (table === "profiles" && account?.startsWith("0000")) {
      rows = own ? this.profiles.filter((row) => row.id === own) : this.profiles;
    }
    if (table === "bookings") {
      rows = rows.filter((row) => row.user_id === account || row.musician_user_id === account);
    }
    const single = request.headers.get("accept")?.includes("vnd.pgrst.object");
    return json(200, single ? rows[0] : rows);
  }

  private session(account: FakeAccount) {
    return {
      access_token: `token-for-${account.id}`,
      refresh_token: "refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.round(Date.now() / 1000) + 3600,
      user: {
        id: account.id,
        email: account.email,
        aud: "authenticated",
        role: "authenticated",
        app_metadata: {},
        user_metadata: {},
        created_at: "2026-07-01T00:00:00.000Z",
      },
    };
  }
}
