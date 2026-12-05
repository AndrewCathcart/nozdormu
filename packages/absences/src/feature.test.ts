import type { ChannelMessage, ChannelPost, ChannelWatcher, Logger } from "@nozdormu/core";
import { describe, expect, it, vi } from "vitest";
import type { AbsenceChannelStore } from "./absence-channels.ts";
import type { AbsenceReader, AbsenceReading } from "./absence-reader.ts";
import { createAbsenceSheet } from "./absence-sheet.ts";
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
  const publish = vi.fn<(channelId: string, message: ChannelMessage) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const logger = {
    info: vi.fn<Logger["info"]>(),
    error: vi.fn<Logger["error"]>(),
  } satisfies Pick<Logger, "info" | "error">;
  const feature = createAbsenceFeature({
    channelId: absencesChannelId,
    read,
    sheet: createAbsenceSheet({ api: fake.api, spreadsheetId }),
    watchedChannels,
    publish,
    now: () => options.now ?? new Date("2026-12-05T12:00:05Z"),
    logger,
  });
  const [watcher] = feature.watchers ?? [];
  if (watcher === undefined) {
    throw new Error("The absences feature has no channel watcher.");
  }
  return { fake, read, publish, logger, watcher: watcher satisfies ChannelWatcher };
}

const replyTo = (messageId: string, content: string) => [
  absencesChannelId,
  {
    content,
    message_reference: { message_id: messageId, fail_if_not_exists: true },
    allowed_mentions: { parse: [], replied_user: false },
  },
];

describe("a new post in the absences channel", () => {
  it("records the days away for the author's player and replies with them, pinging nobody", async () => {
    const { fake, publish, watcher } = setUp({
      readings: [
        away(
          { first: "2027-01-04", last: "2027-01-06" },
          { first: "2027-01-20", last: "2027-01-20" },
        ),
      ],
    });

    await watcher.posted(post());

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", fourthJan2027, sixthJan2027, "", sixthJan2027, "500000000000000001"],
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
    expect(publish.mock.calls).toEqual([
      replyTo("500000000000000001", "Got it: away 4–6 Jan and 20 Jan."),
    ]);
  });

  it("reads the post's dates from the UK day it was posted", async () => {
    const { read, watcher } = setUp({ now: new Date("2027-06-30T23:30:05Z") });

    await watcher.posted(
      post({ content: "away tomorrow", createdAt: new Date("2027-06-30T23:30:00Z") }),
    );

    expect(read).toHaveBeenCalledWith("away tomorrow", "2027-07-01");
  });

  it("ignores chat: no row and no reply", async () => {
    const { fake, publish, watcher } = setUp({ readings: [{ kind: "not_absence" }] });

    await watcher.posted(post({ content: "anyone got a spare flask?" }));

    expect(fake.batches).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it("asks the author to say which days when they're unclear, and records nothing", async () => {
    const { fake, publish, watcher } = setUp({ readings: [{ kind: "unclear" }] });

    await watcher.posted(post({ content: "might be away a few days next month" }));

    expect(fake.batches).toEqual([]);
    expect(publish.mock.calls).toEqual([
      replyTo(
        "500000000000000001",
        "I couldn't tell which days you'll be away, so I haven't recorded anything. Could you edit your post to give the dates, like \"away 4–6 Jan\"?",
      ),
    ]);
  });

  it("tells an author who isn't on the roster that an officer needs to add them, and records nothing", async () => {
    const { fake, publish, watcher } = setUp();

    await watcher.posted(post({ nickname: "Mossbeard" }));

    expect(fake.batches).toEqual([]);
    expect(publish.mock.calls).toEqual([
      replyTo(
        "500000000000000001",
        "I couldn't find you on the roster, so I haven't recorded this. An officer needs to add you; then edit this post and I'll record it.",
      ),
    ]);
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
    const { read, publish, watcher } = setUp();

    await watcher.posted(post(overrides));

    expect(read).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("ignores posts in other channels", async () => {
    const { read, watcher } = setUp();

    await watcher.posted(post({ channelId: "300000000000000002" }));

    expect(read).not.toHaveBeenCalled();
  });

  it("tells the author it couldn't record the post when something fails, and logs why without the post's text", async () => {
    const failure = new Error("Haiku declined to read the post.");
    const { publish, logger, watcher } = setUp({ readings: [failure] });

    await watcher.posted(post());

    expect(publish.mock.calls).toEqual([
      replyTo(
        "500000000000000001",
        "Sorry, I couldn't read this just now. If it's an absence, please tell an officer.",
      ),
    ]);
    expect(logger.error).toHaveBeenCalledWith(
      { event: "absences.failed", messageId: "500000000000000001", err: failure },
      "Couldn't handle an absences post",
    );
  });

  it("logs each post's outcome without its text", async () => {
    const { logger, watcher } = setUp();

    await watcher.posted(post());

    expect(logger.info).toHaveBeenCalledWith(
      {
        event: "absences.handled",
        messageId: "500000000000000001",
        change: "posted",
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
    const { fake, publish, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [away({ first: "2027-01-20", last: "2027-01-20" })],
    });

    await watcher.edited(edit({ content: "away on the 20th instead" }), "made-up absence post");

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
    expect(publish.mock.calls).toEqual([replyTo("500000000000000001", "Got it: away 20 Jan.")]);
  });

  it("handles a fresh edit when Discord no longer had the post's old text, such as after a restart", async () => {
    const { fake, publish, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [away({ first: "2027-01-20", last: "2027-01-20" })],
    });

    await watcher.edited(edit({ content: "away on the 20th instead" }), undefined);

    expect(fake.values("Absences")[1]).toEqual([
      "Brightwhisker",
      twentiethJan2027,
      "",
      "",
      twentiethJan2027,
      "500000000000000001",
    ]);
    expect(publish.mock.calls).toEqual([replyTo("500000000000000001", "Got it: away 20 Jan.")]);
  });

  it("ignores an update to a post its author never edited, such as a pin or a thread starting from it", async () => {
    const { read, publish, watcher } = setUp({ absences: recorded, watchedSince });

    await watcher.edited(post(), undefined);

    expect(read).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("ignores an update after a restart to a post edited long before, such as a pin", async () => {
    const { read, watcher } = setUp({ absences: recorded, watchedSince });

    await watcher.edited(edit({ editedAt: new Date("2026-12-05T11:30:00Z") }), undefined);

    expect(read).not.toHaveBeenCalled();
  });

  it("reads an edited post's dates from the UK day it was first posted", async () => {
    const { read, watcher } = setUp({
      watchedSince: new Date("2026-11-30T00:00:00Z"),
      now: new Date("2026-12-05T12:00:05Z"),
    });

    await watcher.edited(
      edit({ createdAt: new Date("2026-12-01T10:00:00Z"), content: "away tomorrow" }),
      "away tmorrow",
    );

    expect(read).toHaveBeenCalledWith("away tomorrow", "2026-12-01");
  });

  it("removes the post's rows, and says so, when it no longer says the author is away", async () => {
    const { fake, publish, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [{ kind: "not_absence" }],
    });

    await watcher.edited(edit({ content: "scratch that, I can make it" }), "made-up absence post");

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
    expect(publish.mock.calls).toEqual([
      replyTo(
        "500000000000000001",
        "Got it: this post no longer says you'll be away, so I've removed it.",
      ),
    ]);
  });

  it("stays quiet when a chat post is edited and is still chat", async () => {
    const { fake, read, publish, watcher } = setUp({
      watchedSince,
      readings: [{ kind: "not_absence" }],
    });

    await watcher.edited(
      edit({ content: "anyone got two spare flasks?" }),
      "anyone got a spare flask?",
    );

    expect(read).toHaveBeenCalledTimes(1);
    expect(fake.batches).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it("removes the post's rows and asks again when its days become unclear", async () => {
    const { fake, publish, watcher } = setUp({
      absences: recorded,
      watchedSince,
      readings: [{ kind: "unclear" }],
    });

    await watcher.edited(edit({ content: "away at some point" }), "made-up absence post");

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("removes the post's rows when its author is no longer on the roster", async () => {
    const { fake, watcher } = setUp({ absences: recorded, watchedSince });

    await watcher.edited(
      edit({ nickname: "Mossbeard", content: "away 4-6 Jan" }),
      "made-up absence post",
    );

    expect(fake.values("Absences").map((row) => row[0])).toEqual(["Player", "Emberfall"]);
  });

  it("ignores an edit that leaves the text as it was, such as a link preview appearing", async () => {
    const { read, publish, watcher } = setUp({ absences: recorded, watchedSince });

    await watcher.edited(edit(), "made-up absence post");

    expect(read).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("ignores edits to posts made before it started watching the channel", async () => {
    const { read, watcher } = setUp({ watchedSince });

    await watcher.edited(
      edit({ createdAt: new Date("2026-12-01T09:00:00Z"), content: "away 4-6 Jan (edited)" }),
      "away 4-6 Jan",
    );

    expect(read).not.toHaveBeenCalled();
  });

  it("starts watching the channel at its first post, so older posts' edits are left alone", async () => {
    const { read, watcher } = setUp({ readings: [{ kind: "not_absence" }] });

    await watcher.posted(post({ id: "500000000000000002", content: "made-up chat" }));
    await watcher.edited(
      edit({ createdAt: new Date("2026-12-01T09:00:00Z"), content: "away 4-6 Jan (edited)" }),
      "away 4-6 Jan",
    );

    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("a deleted post in the absences channel", () => {
  it("deletes the post's rows without replying", async () => {
    const { fake, publish, watcher } = setUp({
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
    expect(publish).not.toHaveBeenCalled();
  });

  it("ignores deletes in other channels", async () => {
    const { fake, watcher } = setUp({
      absences: [heading, ["Brightwhisker", fourthJan2027, "", "", "", "500000000000000001"]],
    });

    await watcher.deleted({ id: "500000000000000001", channelId: "300000000000000002" });

    expect(fake.batches).toEqual([]);
  });
});

describe("posts arriving close together", () => {
  it("handles them in the order they arrived, so a quick edit wins over the original", async () => {
    const { fake, read, watcher } = setUp();
    const firstReading = Promise.withResolvers<AbsenceReading>();
    read
      .mockImplementationOnce(() => firstReading.promise)
      .mockResolvedValueOnce(away({ first: "2027-01-20", last: "2027-01-20" }));

    const created = watcher.posted(post({ content: "away 4-6 Jan" }));
    const edited = watcher.edited(edit({ content: "away 20 Jan" }), "away 4-6 Jan");
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(1);
    });
    firstReading.resolve(away({ first: "2027-01-04", last: "2027-01-06" }));
    await Promise.all([created, edited]);

    expect(fake.values("Absences").slice(2)).toEqual([
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
  });
});

describe("the first post after going live", () => {
  it("starts watching from when that post was made, so editing it later is still handled", async () => {
    const { read, watcher } = setUp({ now: new Date("2026-12-05T12:00:05Z") });

    await watcher.posted(post({ createdAt: new Date("2026-12-05T12:00:00Z") }));
    await watcher.edited(edit({ content: "away 20 Jan" }), "made-up absence post");

    expect(read).toHaveBeenCalledTimes(2);
  });
});
