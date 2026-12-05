import type {
  ChannelPost,
  ChannelReplier,
  ChannelWatcher,
  Logger,
  ScheduledJob,
} from "@nozdormu/core";
import { describe, expect, it, vi } from "vitest";
import type { AbsenceChannelStore } from "./absence-channels.ts";
import type { AbsenceReader, AbsenceReading } from "./absence-reader.ts";
import { type AbsenceSheet, createAbsenceSheet } from "./absence-sheet.ts";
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
const startOfTest = new Date("2026-12-05T12:00:05Z");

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
  const nonces: string[] = [];
  const gonePosts = new Set<string>();
  let failNextReply = false;
  const live = (replyId: string): FakeReply | undefined =>
    replies.find((reply) => reply.id === replyId && !reply.deleted);
  const replier: ChannelReplier = {
    reply: (channelId, postId, content, nonce) => {
      expect(channelId).toBe(absencesChannelId);
      nonces.push(nonce);
      if (failNextReply) {
        failNextReply = false;
        return Promise.reject(new Error("Discord timed out"));
      }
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
    nonces: () => [...nonces],
    failNextReply: () => {
      failNextReply = true;
    },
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
  readonly sheet?: (sheet: AbsenceSheet) => AbsenceSheet;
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
  let time = options.now ?? startOfTest;
  let recentPosts: readonly ChannelPost[] = [];
  const posts = createFakePostStore();
  const realSheet = createAbsenceSheet({ api: fake.api, spreadsheetId });
  const sheet = options.sheet?.(realSheet) ?? realSheet;
  const replies = createFakeReplier();
  const nicknameOf = vi.fn<(userId: string) => Promise<string | null>>(() =>
    Promise.resolve("Brightwhisker"),
  );
  const logger = {
    info: vi.fn<Logger["info"]>(),
    error: vi.fn<Logger["error"]>(),
  } satisfies Pick<Logger, "info" | "error">;
  const startCopy = (): { watcher: ChannelWatcher; checkJob: ScheduledJob } => {
    const feature = createAbsenceFeature({
      channelId: absencesChannelId,
      read,
      sheet,
      watchedChannels,
      posts,
      replies: replies.replier,
      readRecentPosts: (channelId) => {
        expect(channelId).toBe(absencesChannelId);
        return Promise.resolve([...recentPosts]);
      },
      nicknameOf,
      now: () => time,
      logger,
    });
    const [watcher] = feature.watchers ?? [];
    const [checkJob] = feature.jobs ?? [];
    if (watcher === undefined || checkJob === undefined) {
      throw new Error("The absences feature has no channel watcher or check job.");
    }
    return { watcher, checkJob };
  };
  const { watcher, checkJob } = startCopy();
  return {
    fake,
    read,
    replies,
    nicknameOf,
    logger,
    watcher,
    checkJob,
    startCopy,
    check: async (channelPosts: readonly ChannelPost[]) => {
      recentPosts = channelPosts;
      await checkJob.run();
    },
    later: (minutes: number) => {
      time = new Date(time.getTime() + minutes * 60_000);
    },
  };
}

describe("a new post in the absences channel", () => {
  it("records the days away for the author's player and replies with them", async () => {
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

  it("reads the post's dates as of the UK day it was posted", async () => {
    const { read, watcher } = setUp({ now: new Date("2027-06-30T23:30:05Z") });

    await watcher.seen(
      post({ content: "away tomorrow", createdAt: new Date("2027-06-30T23:30:00Z") }),
    );

    expect(read).toHaveBeenCalledWith("away tomorrow", { written: "2027-07-01" });
  });

  it("ignores chat: no row and no reply", async () => {
    const { fake, replies, watcher } = setUp({ readings: [{ kind: "not_absence" }] });

    await watcher.seen(post({ content: "anyone got a spare flask?" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.sent()).toBe(0);
  });

  it("asks the author to say which days when they're unclear, and records nothing", async () => {
    const { fake, replies, watcher } = setUp({
      readings: [{ kind: "unclear", problem: "no_days" }],
    });

    await watcher.seen(post({ content: "might be away a few days next month" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "I couldn't tell which days you'll be away, so I haven't recorded anything. Could you edit your post to give the dates, like \"away 4–6 Jan\"?",
      ),
    );
  });

  it("says when some of the dates don't exist, and records nothing", async () => {
    const { fake, replies, watcher } = setUp({
      readings: [{ kind: "unclear", problem: "impossible_dates" }],
    });

    await watcher.seen(post({ content: "away 32nd to 35th december" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "Some of those dates don't exist, so I haven't recorded anything. Could you edit your post to give real dates, like \"away 4–6 Jan\"?",
      ),
    );
  });

  it("says when a range ends before it starts, and records nothing", async () => {
    const { replies, watcher } = setUp({
      readings: [{ kind: "unclear", problem: "backwards_range" }],
    });

    await watcher.seen(post({ content: "away 20th to 15th jan" }));

    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        'That range ends before it starts, so I haven\'t recorded anything. Could you edit your post to give the dates in order, like "away 4–6 Jan"?',
      ),
    );
  });

  it("tells an author who isn't on the roster that an officer needs to add them, and records nothing", async () => {
    const { fake, replies, watcher } = setUp();

    await watcher.seen(post({ nickname: "Mossbeard" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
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

  it("replaces the post's rows", async () => {
    const { fake, watcher } = setUp({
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
  });

  it("removes the post's rows when it no longer says the author is away", async () => {
    const { fake, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [{ kind: "not_absence" }],
    });

    await watcher.seen(edit({ content: "scratch that, I can make it" }));

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
  });

  it("removes the post's rows when its days become unclear", async () => {
    const { fake, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [{ kind: "unclear", problem: "no_days" }],
    });

    await watcher.seen(edit({ content: "away at some point" }));

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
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

  it("tells Haiku the UK days an edited post was written and edited", async () => {
    const { read, watcher } = setUp({
      watchedSince: new Date("2026-11-30T00:00:00Z"),
      now: new Date("2026-12-10T12:00:05Z"),
    });

    await watcher.seen(
      edit({
        createdAt: new Date("2026-12-01T10:00:00Z"),
        editedAt: new Date("2026-12-10T12:00:00Z"),
        content: "actually away tomorrow",
      }),
    );

    expect(read).toHaveBeenCalledWith("actually away tomorrow", {
      written: "2026-12-01",
      edited: "2026-12-10",
    });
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
      readings: [{ kind: "unclear", problem: "no_days" }, { kind: "not_absence" }],
    });

    await watcher.seen(post({ content: "away for a bit" }));
    await watcher.seen(edit({ content: "never mind, wrong channel" }));

    expect(replies.visible()).toEqual([]);
  });

  it("isn't sent, and no failure is logged, when the post was deleted just before", async () => {
    const { replies, logger, watcher } = setUp();
    replies.postGone("500000000000000001");

    await watcher.seen(post());

    expect(replies.visible()).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("a deleted post in the absences channel", () => {
  it("loses its rows and the bot's reply, and nothing is said", async () => {
    const { fake, replies, watcher } = setUp();
    await watcher.seen(post());

    await watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.visible()).toEqual([]);
    expect(replies.sent()).toBe(1);
  });

  it("doesn't touch the sheet when the post had no rows, such as chat", async () => {
    const { fake, watcher } = setUp({ readings: [{ kind: "not_absence" }] });
    await watcher.seen(post({ content: "anyone got a spare flask?" }));
    const readsBefore = fake.reads();

    await watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });

    expect(fake.reads()).toBe(readsBefore);
  });

  it("ignores deletes in other channels", async () => {
    const { fake, watcher } = setUp();
    await watcher.seen(post());

    await watcher.deleted({ id: "500000000000000001", channelId: "300000000000000002" });

    expect(fake.values("Absences").map((row) => row[0])).toEqual([
      "Player",
      "Emberfall",
      "Brightwhisker",
    ]);
  });
});

describe("changes arriving while a post is being read", () => {
  it("keep only the edit when the post is edited while it's being read", async () => {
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
    expect(replies.sent()).toBe(1);
    expect(replies.visible()).toEqual(replyOn("500000000000000001", "Got it: away 20 Jan."));
  });

  it("record nothing and say nothing when the post is deleted while it's being read", async () => {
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

  it("remove the rows straight away when the post is deleted while they're being written", async () => {
    const writing = Promise.withResolvers<undefined>();
    let startedWriting = false;
    const { fake, replies, watcher } = setUp({
      sheet: (sheet) => ({
        ...sheet,
        recordAbsences: async (messageId, player, ranges) => {
          startedWriting = true;
          await writing.promise;
          await sheet.recordAbsences(messageId, player, ranges);
        },
      }),
    });

    const created = watcher.seen(post());
    await vi.waitFor(() => {
      expect(startedWriting).toBe(true);
    });
    replies.postGone("500000000000000001");
    const deleted = watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });
    writing.resolve(undefined);
    await Promise.all([created, deleted]);

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
  });

  it("skip reading an older version still waiting its turn once a newer one has arrived", async () => {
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

describe("an update that doesn't change the post, such as a pin or a link preview", () => {
  it("is ignored", async () => {
    const { read, replies, watcher } = setUp();

    await watcher.seen(post());
    await watcher.seen(post());

    expect(read).toHaveBeenCalledTimes(1);
    expect(replies.sent()).toBe(1);
  });

  it("is ignored by another copy of the bot too, such as after a restart", async () => {
    const { read, watcher, startCopy } = setUp();
    await watcher.seen(post());

    await startCopy().watcher.seen(post());

    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("two different posts arriving at once", () => {
  it("are both recorded", async () => {
    const { fake, watcher } = setUp();

    await Promise.all([
      watcher.seen(post()),
      watcher.seen(post({ id: "500000000000000002", createdAt: new Date("2026-12-05T12:00:01Z") })),
    ]);

    expect(fake.values("Absences").map((row) => row[5])).toEqual([
      "Message ID",
      undefined,
      "500000000000000001",
      "500000000000000002",
    ]);
  });
});

describe("two copies of the bot running at once, as during a deploy", () => {
  it("handle each version of a post once between them", async () => {
    const { read, replies, watcher, startCopy } = setUp();

    await Promise.all([watcher.seen(post()), startCopy().watcher.seen(post())]);

    expect(read).toHaveBeenCalledTimes(1);
    expect(replies.sent()).toBe(1);
  });
});

describe("a post whose handling failed", () => {
  it("is logged without the post's text, and gets no reply while the bot will try again", async () => {
    const failure = new Error("Haiku declined to read the post.");
    const { replies, logger, watcher } = setUp({ readings: [failure] });

    await watcher.seen(post());

    expect(replies.sent()).toBe(0);
    expect(logger.error).toHaveBeenCalledWith(
      { event: "absences.failed", messageId: "500000000000000001", err: failure },
      "Couldn't handle an absences post",
    );
  });

  it("is tried again by the check five minutes later", async () => {
    const { fake, replies, watcher, check, later } = setUp({
      readings: [new Error("Overloaded"), away({ first: "2027-01-04", last: "2027-01-06" })],
    });
    await watcher.seen(post());

    later(6);
    await check([post()]);

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", fourthJan2027, sixthJan2027, "", sixthJan2027, "500000000000000001"],
    ]);
    expect(replies.visible()).toEqual(replyOn("500000000000000001", "Got it: away 4–6 Jan."));
  });

  it("isn't tried again within five minutes, while another copy may still be handling it", async () => {
    const { read, watcher, check, later } = setUp({ readings: [new Error("Overloaded")] });
    await watcher.seen(post());

    later(4);
    await check([post()]);

    expect(read).toHaveBeenCalledTimes(1);
  });

  it("is tried three times in all, and only after the third is the author told the bot is having trouble", async () => {
    const { read, replies, watcher, check, later } = setUp({
      readings: [new Error("Overloaded")],
    });
    await watcher.seen(post());

    later(6);
    await check([post()]);
    const repliesAfterTwoTries = replies.sent();
    later(6);
    await check([post()]);
    later(6);
    await check([post()]);

    expect(repliesAfterTwoTries).toBe(0);
    expect(read).toHaveBeenCalledTimes(3);
    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "I'm having trouble recording absences right now, so I couldn't record this. If it's an absence, please tell an officer.",
      ),
    );
  });

  it("counts a failed nickname lookup as a failed try, so the third one still tells the author", async () => {
    const { replies, nicknameOf, check, later } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
    });
    nicknameOf.mockRejectedValue(new Error("Discord answered 503"));

    for (const _ of [1, 2, 3]) {
      await check([post({ nickname: null })]);
      later(6);
    }

    expect(replies.visible()).toEqual(
      replyOn(
        "500000000000000001",
        "I'm having trouble recording absences right now, so I couldn't record this. If it's an absence, please tell an officer.",
      ),
    );
  });

  it("whose rows Google wrote while reporting an error are still removed when the post is deleted", async () => {
    let recordFails = true;
    let removeFails = true;
    const { fake, watcher, check } = setUp({
      sheet: (sheet) => ({
        ...sheet,
        recordAbsences: async (messageId, player, ranges) => {
          await sheet.recordAbsences(messageId, player, ranges);
          if (recordFails) {
            recordFails = false;
            throw new Error("Google Sheets answered HTTP 503 (UNAVAILABLE).");
          }
        },
        removeAbsences: (messageId) => {
          if (removeFails) {
            removeFails = false;
            return Promise.reject(new Error("Google Sheets answered HTTP 503 (UNAVAILABLE)."));
          }
          return sheet.removeAbsences(messageId);
        },
      }),
    });
    await watcher.seen(post());
    await watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });

    await check([]);

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
  });
});

describe("a post with no text, such as a picture on its own", () => {
  it("is ignored even after an edit, since Discord also gives no text when the bot can't read message content", async () => {
    const { fake, read, watcher } = setUp({ watchedSince: new Date("2026-12-05T11:00:00Z") });
    await watcher.seen(post());

    await watcher.seen(edit({ content: "" }));

    expect(read).toHaveBeenCalledTimes(1);
    expect(fake.values("Absences").map((row) => row[0])).toEqual([
      "Player",
      "Emberfall",
      "Brightwhisker",
    ]);
  });
});

describe("the bot's replies to one version of a post", () => {
  it("carry the same nonce on every try", async () => {
    const { replies, watcher, check, later } = setUp({
      watchedSince: new Date("2026-12-05T11:00:00Z"),
    });
    replies.failNextReply();
    await watcher.seen(post());

    later(6);
    await check([post()]);

    const [first, retried] = replies.nonces();
    expect(retried).toBe(first);
    expect(first?.length).toBeLessThanOrEqual(25);
  });

  it("carry a different nonce from the post's next version", async () => {
    const { replies, watcher } = setUp({ watchedSince: new Date("2026-12-05T11:00:00Z") });
    replies.postGone("500000000000000001");

    await watcher.seen(post());
    await watcher.seen(edit());

    const [first, second] = replies.nonces();
    expect(second).not.toBe(first);
  });
});

describe("the check every few minutes", () => {
  it("runs every two minutes as absences.check", () => {
    const { checkJob } = setUp();

    expect(checkJob).toMatchObject({ name: "absences.check", intervalMs: 120_000 });
  });

  it("handles posts made while the bot was offline, skipping ones already handled", async () => {
    const { read, watcher, check } = setUp({ watchedSince: new Date("2026-12-01T00:00:00Z") });
    await watcher.seen(post({ content: "handled before" }));

    await check([
      post({ content: "handled before" }),
      post({
        id: "500000000000000002",
        content: "posted while offline",
        createdAt: new Date("2026-12-05T12:10:00Z"),
      }),
      post({
        id: "500000000000000003",
        content: "posted later while offline",
        createdAt: new Date("2026-12-05T12:20:00Z"),
      }),
    ]);

    expect(read.mock.calls.map(([content]) => content)).toEqual([
      "handled before",
      "posted while offline",
      "posted later while offline",
    ]);
  });

  it("looks up an author's server nickname only for a post it's about to handle", async () => {
    const { nicknameOf, watcher, check } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
    });
    await watcher.seen(post());

    await check([
      post({ nickname: null }),
      post({
        id: "500000000000000002",
        nickname: null,
        createdAt: new Date("2026-12-05T12:10:00Z"),
      }),
    ]);

    expect(nicknameOf.mock.calls).toEqual([["600000000000000001"]]);
  });

  it("matches the author to the roster by the server nickname it looked up", async () => {
    const { fake, check } = setUp({ watchedSince: new Date("2026-12-01T00:00:00Z") });

    await check([post({ nickname: null })]);

    expect(fake.values("Absences")[2]?.[0]).toBe("Brightwhisker");
  });

  it("handles an edit made while the bot was offline", async () => {
    const { fake, watcher, check } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
      readings: [
        away({ first: "2027-01-04", last: "2027-01-06" }),
        away({ first: "2027-01-20", last: "2027-01-20" }),
      ],
    });
    await watcher.seen(post());

    await check([edit({ content: "away 20 Jan" })]);

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
  });

  it("removes the rows and reply of a post deleted while the bot was offline", async () => {
    const { fake, replies, watcher, check } = setUp({
      watchedSince: new Date("2026-12-01T00:00:00Z"),
      readings: [
        { kind: "not_absence" },
        away({ first: "2027-01-04", last: "2027-01-06" }),
        { kind: "not_absence" },
      ],
    });
    await watcher.seen(post({ id: "500000000000000001", content: "older chat" }));
    await watcher.seen(post({ id: "500000000000000002" }));
    await watcher.seen(post({ id: "500000000000000003", content: "newer chat" }));

    await check([
      post({ id: "500000000000000001", content: "older chat" }),
      post({ id: "500000000000000003", content: "newer chat" }),
    ]);

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(replies.visible()).toEqual([]);
  });

  it("finishes a delete that failed part-way", async () => {
    let failRemoval = true;
    const { fake, watcher, check } = setUp({
      sheet: (sheet) => ({
        ...sheet,
        removeAbsences: (messageId) => {
          if (failRemoval) {
            failRemoval = false;
            return Promise.reject(new Error("Google Sheets answered HTTP 503 (UNAVAILABLE)."));
          }
          return sheet.removeAbsences(messageId);
        },
      }),
    });
    await watcher.seen(post());
    await watcher.deleted({ id: "500000000000000001", channelId: absencesChannelId });

    await check([]);

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
  });

  it("leaves the channel's existing posts alone the first time it runs", async () => {
    const { read, check } = setUp({ now: new Date("2026-12-05T13:00:00Z") });

    await check([post(), edit({ id: "500000000000000002" })]);

    expect(read).not.toHaveBeenCalled();
  });
});
