import type { ChannelPost, ChannelReplier, ChannelWatcher, Logger } from "@nozdormu/core";
import { describe, expect, it, vi } from "vitest";
import type { AbsenceChannelStore } from "./absence-channels.ts";
import type { AbsenceReader, AbsenceReading } from "./absence-reader.ts";
import { createAbsenceSheet } from "./absence-sheet.ts";
import { createFakePostStore } from "./fake-posts.ts";
import { createFakeSheets } from "./fake-sheets.ts";
import { createAbsenceFeature } from "./feature.ts";

const absencesChannelId = "300000000000000001";
const spreadsheetId = "made-up-officer-sheet";
const heading = [
  "Player",
  "First day away",
  "Last day away",
  "Note",
  "Last day (calc)",
  "Message ID",
];
const fourthJan2027 = 46391;
const sixthJan2027 = 46393;
const twentiethJan2027 = 46407;
const christmasEve2026 = 46380;

const away = (...ranges: { first: string; last: string }[]): AbsenceReading => ({
  kind: "absence",
  ranges,
});

function post(overrides: Partial<ChannelPost> = {}): ChannelPost {
  return {
    id: "500000000000000001",
    channelId: absencesChannelId,
    content: "made-up absence post",
    createdAt: new Date("2026-12-05T12:00:00Z"),
    editedAt: null,
    author: { id: "600000000000000001", username: "made_up_user", globalName: null, bot: false },
    nickname: "Brightwhisker",
    fromWebhook: false,
    system: false,
    ...overrides,
  };
}

function edit(overrides: Partial<ChannelPost> = {}): ChannelPost {
  return post({ editedAt: new Date("2026-12-05T12:00:04Z"), ...overrides });
}

interface FakeReply {
  readonly id: string;
  readonly postId: string;
  content: string;
  deleted: boolean;
}

function createFakeReplier() {
  const replies: FakeReply[] = [];
  const gonePosts = new Set<string>();
  const live = (replyId: string): FakeReply | undefined =>
    replies.find((reply) => reply.id === replyId && !reply.deleted);
  const replier: ChannelReplier = {
    reply: (channelId, postId, content) => {
      expect(channelId).toBe(absencesChannelId);
      if (gonePosts.has(postId)) {
        return Promise.resolve(undefined);
      }
      const id = String(700_000_000_000_000_000n + BigInt(replies.length + 1));
      replies.push({ id, postId, content, deleted: false });
      return Promise.resolve(id);
    },
    edit: (_channelId, replyId, content) => {
      const reply = live(replyId);
      if (reply !== undefined) {
        reply.content = content;
      }
      return Promise.resolve(reply !== undefined);
    },
    remove: (_channelId, replyId) => {
      const reply = live(replyId);
      if (reply !== undefined) {
        reply.deleted = true;
      }
      return Promise.resolve();
    },
  };
  return {
    replier,
    visible: () =>
      replies.filter((reply) => !reply.deleted).map(({ postId, content }) => ({ postId, content })),
    sent: () => replies.length,
    postGone: (postId: string) => {
      gonePosts.add(postId);
    },
    deleteByHand: (index: number) => {
      const reply = replies[index];
      if (reply !== undefined) {
        reply.deleted = true;
      }
    },
  };
}

const replyOn = (postId: string, content: string) => [{ postId, content }];

interface SetUpOptions {
  readonly readings?: readonly (AbsenceReading | Error)[];
  readonly absences?: readonly (readonly (string | number)[])[];
  readonly watchedSince?: Date;
  readonly now?: Date;
}

function setUp(options: SetUpOptions = {}) {
  const fake = createFakeSheets(spreadsheetId, [
    {
      title: "Roster",
      sheetId: 40,
      rows: [
        ["Player", "Main"],
        ["Brightwhisker", "Brightwhisker"],
      ],
    },
    {
      title: "Absences",
      sheetId: 41,
      rows: options.absences ?? [heading, ["Emberfall", christmasEve2026, "", "dentist"]],
      lastDayFormulaColumn: 4,
    },
  ]);
  const readings = [...(options.readings ?? [away({ first: "2027-01-04", last: "2027-01-06" })])];
  const read = vi.fn<AbsenceReader>(() => {
    const next = readings.length > 1 ? readings.shift() : readings[0];
    return next instanceof Error
      ? Promise.reject(next)
      : Promise.resolve(next ?? { kind: "not_absence" });
  });
  let stored = options.watchedSince;
  const watchedChannels: AbsenceChannelStore = {
    watchSince: (_channelId, now) => {
      stored ??= now;
      return Promise.resolve(stored);
    },
  };
  const posts = createFakePostStore();
  const sheet = createAbsenceSheet({ api: fake.api, spreadsheetId });
  const replies = createFakeReplier();
  const logger = {
    info: vi.fn<Logger["info"]>(),
    error: vi.fn<Logger["error"]>(),
  } satisfies Pick<Logger, "info" | "error">;
  const startWatcher = (): ChannelWatcher => {
    const feature = createAbsenceFeature({
      channelId: absencesChannelId,
      read,
      sheet,
      watchedChannels,
      posts,
      replies: replies.replier,
      now: () => options.now ?? new Date("2026-12-05T12:00:05Z"),
      logger,
    });
    const [watcher] = feature.watchers ?? [];
    if (watcher === undefined) {
      throw new Error("The absences feature has no channel watcher.");
    }
    return watcher;
  };
  return { fake, read, replies, logger, watcher: startWatcher(), startWatcher };
}

describe("a new post in the absences channel", () => {
  it("records the days away for the author's player and replies with them, pinging nobody", async () => {
    const { fake, replies, watcher } = setUp({
      readings: [
        away(
          { first: "2027-01-04", last: "2027-01-06" },
          { first: "2027-01-20", last: "2027-01-20" },
        ),
      ],
    });

    await watcher.seen(post());

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", fourthJan2027, sixthJan2027, "", sixthJan2027, "500000000000000001"],
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
    expect(replies.visible()).toEqual(
      replyOn("500000000000000001", "Got it: away 4–6 Jan and 20 Jan."),
    );
  });

  it("reads the post's dates from the UK day it was posted", async () => {
    const { read, watcher } = setUp({ now: new Date("2027-06-30T23:30:05Z") });

    await watcher.seen(
      post({ content: "away tomorrow", createdAt: new Date("2027-06-30T23:30:00Z") }),
    );

    expect(read).toHaveBeenCalledWith("away tomorrow", "2027-07-01");
  });

  it("ignores chat: no row and no reply", async () => {
    const { fake, replies, watcher } = setUp({ readings: [{ kind: "not_absence" }] });

    await watcher.seen(post({ content: "anyone got a spare flask?" }));

    expect(fake.batches).toEqual([]);
    expect(replies.sent()).toBe(0);
  });

  it("asks the author to say which days when they're unclear, and records nothing", async () => {
    const { fake, replies, watcher } = setUp({ readings: [{ kind: "unclear" }] });

    await watcher.seen(post({ content: "might be away a few days next month" }));

    expect(fake.batches).toEqual([]);
    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "I couldn't tell which days you'll be away, so I haven't recorded anything. Could you edit your post to give the dates, like \"away 4–6 Jan\"?",
      ),
    );
  });

  it("tells an author who isn't on the roster that an officer needs to add them, and records nothing", async () => {
    const { fake, replies, watcher } = setUp();

    await watcher.seen(post({ nickname: "Mossbeard" }));

    expect(fake.batches).toEqual([]);
    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "I couldn't find you on the roster, so I haven't recorded this. An officer needs to add you; then edit this post and I'll record it.",
      ),
    );
  });

  it.each([
    [
      "a bot",
      {
        author: { id: "700000000000000001", username: "made_up_bot", globalName: null, bot: true },
      },
    ],
    ["a webhook", { fromWebhook: true }],
    ["Discord itself, such as a pin notice", { system: true }],
    ["nobody in text, such as a picture on its own", { content: "" }],
  ])("ignores a post by %s without reading it", async (_, overrides) => {
    const { read, replies, watcher } = setUp();

    await watcher.seen(post(overrides));

    expect(read).not.toHaveBeenCalled();
    expect(replies.sent()).toBe(0);
  });

  it("ignores posts in other channels", async () => {
    const { read, watcher } = setUp();

    await watcher.seen(post({ channelId: "300000000000000002" }));

    expect(read).not.toHaveBeenCalled();
  });

  it("tells the author it couldn't read the post when something fails, and logs why without the post's text", async () => {
    const failure = new Error("Haiku declined to read the post.");
    const { replies, logger, watcher } = setUp({ readings: [failure] });

    await watcher.seen(post());

    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "Sorry, I couldn't read this just now. If it's an absence, please tell an officer.",
      ),
    );
    expect(logger.error).toHaveBeenCalledWith(
      { event: "absences.failed", messageId: "500000000000000001", err: failure },
      "Couldn't handle an absences post",
    );
  });

  it("logs each post's outcome without its text", async () => {
    const { logger, watcher } = setUp();

    await watcher.seen(post());

    expect(logger.info).toHaveBeenCalledWith(
      {
        event: "absences.handled",
        messageId: "500000000000000001",
        edited: false,
        outcome: "recorded",
        ranges: 1,
      },
      "Handled an absences post",
    );
  });
});

describe("an edited post in the absences channel", () => {
  const recorded = [
    heading,
    ["Brightwhisker", fourthJan2027, sixthJan2027, "", "", "500000000000000001"],
    ["Emberfall", christmasEve2026, "", "dentist"],
  ];
  const watchedSince = new Date("2026-12-05T11:00:00Z");

  it("replaces the post's rows and replies again", async () => {
    const { fake, replies, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [away({ first: "2027-01-20", last: "2027-01-20" })],
    });

    await watcher.seen(edit({ content: "away on the 20th instead" }));

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
    expect(replies.visible()).toEqual(replyOn("500000000000000001", "Got it: away 20 Jan."));
  });

  it("removes the post's rows, and says so, when it no longer says the author is away", async () => {
    const { fake, replies, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [{ kind: "not_absence" }],
    });

    await watcher.seen(edit({ content: "scratch that, I can make it" }));

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "Got it: this post no longer says you'll be away, so I've removed it.",
      ),
    );
  });

  it("stays quiet when a chat post is edited and is still chat", async () => {
    const { fake, read, replies, watcher } = setUp({
      watchedSince,
      readings: [{ kind: "not_absence" }],
    });

    await watcher.seen(edit({ content: "anyone got two spare flasks?" }));

    expect(read).toHaveBeenCalledTimes(1);
    expect(fake.batches).toEqual([]);
    expect(replies.sent()).toBe(0);
  });

  it("removes the post's rows and asks again when its days become unclear", async () => {
    const { fake, replies, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [{ kind: "unclear" }],
    });

    await watcher.seen(edit({ content: "away at some point" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.sent()).toBe(1);
  });

  it("removes the post's rows when its author is no longer on the roster", async () => {
    const { fake, watcher } = setUp({ absences: recorded, watchedSince });

    await watcher.seen(edit({ nickname: "Mossbeard", content: "away 4-6 Jan" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
  });

  it("ignores edits to posts made before it started watching the channel", async () => {
    const { read, watcher } = setUp({ watchedSince });

    await watcher.seen(
      edit({ createdAt: new Date("2026-12-01T09:00:00Z"), content: "away 4-6 Jan (edited)" }),
    );

    expect(read).not.toHaveBeenCalled();
  });

  it("reads an edited post's dates from the UK day it was first posted", async () => {
    const { read, watcher } = setUp({ watchedSince: new Date("2026-11-30T00:00:00Z") });

    await watcher.seen(
      edit({ createdAt: new Date("2026-12-01T10:00:00Z"), content: "away tomorrow" }),
    );

    expect(read).toHaveBeenCalledWith("away tomorrow", "2026-12-01");
  });
});

describe("the bot's reply to a post", () => {
  const watchedSince = new Date("2026-12-05T11:00:00Z");

  it("is edited, not sent again, when the post is edited", async () => {
    const { replies, watcher } = setUp({
      watchedSince,
      readings: [
        away({ first: "2027-01-04", last: "2027-01-06" }),
        away({ first: "2027-01-20", last: "2027-01-20" }),
      ],
    });

    await watcher.seen(post());
    await watcher.seen(edit({ content: "away 20 Jan instead" }));

    expect(replies.sent()).toBe(1);
    expect(replies.visible()).toEqual(replyOn("500000000000000001", "Got it: away 20 Jan."));
  });

  it("is sent again when someone deleted the earlier one", async () => {
    const { replies, watcher } = setUp({
      watchedSince,
      readings: [
        away({ first: "2027-01-04", last: "2027-01-06" }),
        away({ first: "2027-01-20", last: "2027-01-20" }),
      ],
    });
    await watcher.seen(post());
    replies.deleteByHand(0);

    await watcher.seen(edit({ content: "away 20 Jan instead" }));

    expect(replies.visible()).toEqual(replyOn("500000000000000001", "Got it: away 20 Jan."));
  });

  it("says the absence was removed when the post is edited into chat", async () => {
    const { replies, watcher } = setUp({
      watchedSince,
      readings: [away({ first: "2027-01-04", last: "2027-01-06" }), { kind: "not_absence" }],
    });

    await watcher.seen(post());
    await watcher.seen(edit({ content: "scratch that, I can make it" }));

    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "Got it: this post no longer says you'll be away, so I've removed it.",
      ),
    );
  });

  it("is deleted when a post it asked about is edited into chat", async () => {
    const { replies, watcher } = setUp({
      watchedSince,
      readings: [{ kind: "unclear" }, { kind: "not_absence" }],
    });

    await watcher.seen(post({ content: "away for a bit" }));
    await watcher.seen(edit({ content: "never mind, wrong channel" }));

    expect(replies.visible()).toEqual([]);
  });

  it("is deleted, with nothing said, when the post is deleted", async () => {
    const { fake, replies, watcher } = setUp({ watchedSince });

    await watcher.seen(post());
    await watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });

    expect(replies.visible()).toEqual([]);
    expect(replies.sent()).toBe(1);
    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
  });
});

describe("a post deleted just before the bot replies", () => {
  it("gets no reply, and no failure is logged", async () => {
    const { replies, logger, watcher } = setUp();
    replies.postGone("500000000000000001");

    await watcher.seen(post());

    expect(replies.visible()).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("an update that doesn't change the post", () => {
  it("is ignored, such as a pin, a thread starting from the post or a link preview appearing", async () => {
    const { read, replies, watcher } = setUp();

    await watcher.seen(post());
    await watcher.seen(post());

    expect(read).toHaveBeenCalledTimes(1);
    expect(replies.sent()).toBe(1);
  });

  it("is ignored after a restart too", async () => {
    const { read, watcher, startWatcher } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
    });
    await watcher.seen(edit());

    await startWatcher().seen(edit());

    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("a deleted post in the absences channel", () => {
  it("deletes the post's rows without replying", async () => {
    const { fake, replies, watcher } = setUp({
      absences: [
        heading,
        ["Brightwhisker", fourthJan2027, sixthJan2027, "", "", "500000000000000001"],
        ["Emberfall", christmasEve2026, "", "dentist"],
      ],
    });

    await watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
    expect(replies.sent()).toBe(0);
  });

  it("ignores deletes in other channels", async () => {
    const { fake, watcher } = setUp({
      absences: [heading, ["Brightwhisker", fourthJan2027, "", "", "", "500000000000000001"]],
    });

    await watcher.deleted({ id: "500000000000000001", channelId: "300000000000000002" });

    expect(fake.batches).toEqual([]);
  });
});

describe("changes arriving while a post is being read", () => {
  it("keeps only the edit when the post is edited while it's being read", async () => {
    const { fake, read, replies, watcher } = setUp();
    const firstReading = Promise.withResolvers<AbsenceReading>();
    read
      .mockImplementationOnce(() => firstReading.promise)
      .mockResolvedValueOnce(away({ first: "2027-01-20", last: "2027-01-20" }));

    const created = watcher.seen(post({ content: "away 4-6 Jan" }));
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
    });
    const edited = watcher.seen(edit({ content: "away 20 Jan" }));
    firstReading.resolve(away({ first: "2027-01-04", last: "2027-01-06" }));
    await Promise.all([created, edited]);

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
    expect(replies.visible()).toEqual(replyOn("500000000000000001", "Got it: away 20 Jan."));
  });

  it("records nothing and stays quiet when the post is deleted while it's being read", async () => {
    const { fake, read, replies, watcher } = setUp();
    const reading = Promise.withResolvers<AbsenceReading>();
    read.mockImplementationOnce(() => reading.promise);

    const created = watcher.seen(post());
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
    });
    const deleted = watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });
    reading.resolve(away({ first: "2027-01-04", last: "2027-01-06" }));
    await Promise.all([created, deleted]);

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.sent()).toBe(0);
  });

  it("doesn't read an older version still waiting its turn once a newer one has arrived", async () => {
    const { read, watcher } = setUp();
    const firstReading = Promise.withResolvers<AbsenceReading>();
    read.mockImplementationOnce(() => firstReading.promise);

    const other = watcher.seen(post({ id: "500000000000000002" }));
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
    });
    const created = watcher.seen(post({ content: "away 4-6 Jan" }));
    const edited = watcher.seen(edit({ content: "away 20 Jan" }));
    firstReading.resolve({ kind: "not_absence" });
    await Promise.all([other, created, edited]);

    expect(read.mock.calls.map(([content]) => content)).toEqual([
      "made-up absence post",
      "away 20 Jan",
    ]);
  });
});

describe("two copies of the bot running at once, as during a deploy", () => {
  it("handle each version of a post once between them", async () => {
    const { read, replies, watcher, startWatcher } = setUp();
    const otherCopy = startWatcher();

    await Promise.all([watcher.seen(post()), otherCopy.seen(post())]);

    expect(read).toHaveBeenCalledTimes(1);
    expect(replies.sent()).toBe(1);
  });
});

describe("starting up", () => {
  it("handles posts made while it was offline, oldest first, skipping ones it already handled", async () => {
    const { read, watcher, startWatcher } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
    });
    await watcher.seen(post({ id: "500000000000000001", content: "handled before the restart" }));

    await startWatcher().started([
      post({ id: "500000000000000001", content: "handled before the restart" }),
      post({
        id: "500000000000000003",
        content: "posted later while offline",
        createdAt: new Date("2026-12-05T12:20:00Z"),
      }),
      post({
        id: "500000000000000002",
        content: "posted while offline",
        createdAt: new Date("2026-12-05T12:10:00Z"),
      }),
    ]);

    expect(read.mock.calls.map(([content]) => content)).toEqual([
      "handled before the restart",
      "posted while offline",
      "posted later while offline",
    ]);
  });

  it("handles an edit made while it was offline", async () => {
    const { fake, watcher, startWatcher } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
      readings: [
        away({ first: "2027-01-04", last: "2027-01-06" }),
        away({ first: "2027-01-20", last: "2027-01-20" }),
      ],
    });
    await watcher.seen(post());

    await startWatcher().started([edit({ content: "away 20 Jan" })]);

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
  });

  it("leaves the channel's existing posts alone the first time it starts", async () => {
    const { read, watcher } = setUp({ now: new Date("2026-12-05T13:00:00Z") });

    await watcher.started([post(), edit({ id: "500000000000000002" })]);

    expect(read).not.toHaveBeenCalled();
  });

  it("starts watching from the first post it sees when it couldn't read the channel back", async () => {
    const { read, watcher } = setUp({ now: new Date("2026-12-05T12:00:05Z") });

    await watcher.seen(post({ createdAt: new Date("2026-12-05T12:00:00Z") }));
    await watcher.seen(edit({ content: "away 20 Jan" }));

    expect(read).toHaveBeenCalledTimes(2);
  });
});
