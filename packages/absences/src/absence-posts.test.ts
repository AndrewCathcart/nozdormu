import { useTestDatabase } from "@nozdormu/db/testing";
import { describe, expect, it } from "vitest";
import { createAbsencePostStore } from "./absence-posts.ts";

const database = useTestDatabase();

const posted = new Date("2026-12-05T12:00:00Z");
const editedOnce = new Date("2026-12-05T12:01:00Z");
const editedTwice = new Date("2026-12-05T12:02:00Z");
const atMinutes = (minutes: number): Date => new Date(posted.getTime() + minutes * 60_000);

describe("claiming a post's version", () => {
  it("lets the first claim through", async () => {
    const store = createAbsencePostStore(database.db);

    expect(await store.claim("500000000000000101", posted, atMinutes(0))).toBe(true);
  });

  it("turns away the same version while it's being handled, such as from another copy of the bot", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000102", posted, atMinutes(0));

    expect(await store.claim("500000000000000102", posted, atMinutes(4))).toBe(false);
  });

  it("lets a newer version through and turns away an older one", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000103", editedOnce, atMinutes(1));

    expect([
      await store.claim("500000000000000103", posted, atMinutes(2)),
      await store.claim("500000000000000103", editedTwice, atMinutes(2)),
    ]).toEqual([false, true]);
  });

  it("tries an unfinished version again once its claim is five minutes old", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000104", posted, atMinutes(0));

    expect([
      await store.claim("500000000000000104", posted, atMinutes(4.9)),
      await store.claim("500000000000000104", posted, atMinutes(5.1)),
    ]).toEqual([false, true]);
  });

  it("stops trying an unfinished version after three tries", async () => {
    const store = createAbsencePostStore(database.db);

    const tries = [
      await store.claim("500000000000000105", posted, atMinutes(0)),
      await store.claim("500000000000000105", posted, atMinutes(6)),
      await store.claim("500000000000000105", posted, atMinutes(12)),
      await store.claim("500000000000000105", posted, atMinutes(18)),
    ];

    expect(tries).toEqual([true, true, true, false]);
  });

  it("never tries a finished version again", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000106", posted, atMinutes(0));

    await store.finish("500000000000000106", posted, true);

    expect(await store.claim("500000000000000106", posted, atMinutes(10))).toBe(false);
  });

  it("only finishes the version it was given", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000107", posted, atMinutes(0));
    await store.claim("500000000000000107", editedOnce, atMinutes(1));

    await store.finish("500000000000000107", posted, true);

    expect(await store.claim("500000000000000107", editedOnce, atMinutes(7))).toBe(true);
  });

  it("knows whether a version is still the newest", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000108", posted, atMinutes(0));
    await store.claim("500000000000000108", editedOnce, atMinutes(1));

    expect([
      await store.isNewest("500000000000000108", posted),
      await store.isNewest("500000000000000108", editedOnce),
    ]).toEqual([false, true]);
  });
});

describe("deleting a post", () => {
  it("says whether the post had rows and a reply", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000201", posted, atMinutes(0));
    await store.rememberReply("500000000000000201", "700000000000000201");
    await store.finish("500000000000000201", posted, true);

    expect(await store.markDeleted("500000000000000201", atMinutes(1))).toEqual({
      hasRows: true,
      replyId: "700000000000000201",
      unfinished: false,
    });
  });

  it("says when the post's newest version was still being handled", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000207", posted, atMinutes(0));

    expect(await store.markDeleted("500000000000000207", atMinutes(1))).toEqual({
      hasRows: false,
      replyId: undefined,
      unfinished: true,
    });
  });

  it("makes the post's versions no longer the newest, and turns away later ones", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000202", posted, atMinutes(0));

    await store.markDeleted("500000000000000202", atMinutes(1));

    expect([
      await store.isNewest("500000000000000202", posted),
      await store.claim("500000000000000202", editedTwice, atMinutes(2)),
    ]).toEqual([false, false]);
  });

  it("remembers a delete for a post it hasn't handled yet, with no rows or reply", async () => {
    const store = createAbsencePostStore(database.db);

    const deleted = await store.markDeleted("500000000000000203", atMinutes(0));

    expect(deleted).toEqual({ hasRows: false, replyId: undefined, unfinished: false });
    expect(await store.claim("500000000000000203", posted, atMinutes(1))).toBe(false);
  });

  it("lists deleted posts whose rows or reply are still there, until the delete is finished", async () => {
    const store = createAbsencePostStore(database.db);
    for (const id of ["500000000000000211", "500000000000000212", "500000000000000213"]) {
      await store.claim(id, posted, atMinutes(0));
    }
    await store.finish("500000000000000211", posted, true);
    await store.rememberReply("500000000000000212", "700000000000000212");
    await store.finish("500000000000000212", posted, false);
    await store.finish("500000000000000213", posted, false);
    for (const id of ["500000000000000211", "500000000000000212", "500000000000000213"]) {
      await store.markDeleted(id, atMinutes(1));
    }
    await store.finishDelete("500000000000000212");

    const unfinished = await store.unfinishedDeletes();

    const ours = ["500000000000000211", "500000000000000212", "500000000000000213"];
    expect(unfinished.filter((id) => ours.includes(id))).toEqual(["500000000000000211"]);
  });
});

describe("listing posts", () => {
  it("lists the posts not deleted between two message IDs, in ID order", async () => {
    const store = createAbsencePostStore(database.db);
    for (const id of [
      "500000000000000301",
      "500000000000000302",
      "500000000000000303",
      "500000000000000399",
      "50000000000000031",
    ]) {
      await store.claim(id, posted, atMinutes(0));
    }
    await store.markDeleted("500000000000000302", atMinutes(1));

    expect(await store.postsBetween("500000000000000301", "500000000000000350")).toEqual([
      "500000000000000301",
      "500000000000000303",
    ]);
  });
});

describe("the bot's replies", () => {
  it("has no reply for a post it hasn't replied to", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000401", posted, atMinutes(0));

    expect(await store.replyOf("500000000000000401")).toBeUndefined();
  });

  it("remembers its reply to a post, and forgets it", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000402", posted, atMinutes(0));

    await store.rememberReply("500000000000000402", "700000000000000402");
    const remembered = await store.replyOf("500000000000000402");
    await store.rememberReply("500000000000000402", null);

    expect([remembered, await store.replyOf("500000000000000402")]).toEqual([
      "700000000000000402",
      undefined,
    ]);
  });
});

describe("exclusive work", () => {
  it("runs one piece at a time, even across separate copies of the bot", async () => {
    const first = createAbsencePostStore(database.db);
    const second = createAbsencePostStore(database.db);
    const order: string[] = [];
    const firstHolding = Promise.withResolvers<undefined>();
    const releaseFirst = Promise.withResolvers<undefined>();

    const one = first.exclusively(async () => {
      order.push("first started");
      firstHolding.resolve(undefined);
      await releaseFirst.promise;
      order.push("first finished");
    });
    await firstHolding.promise;
    const two = second.exclusively(() => {
      order.push("second started");
      return Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    releaseFirst.resolve(undefined);
    await Promise.all([one, two]);

    expect(order).toEqual(["first started", "first finished", "second started"]);
  });

  it("gives back what the work returns", async () => {
    const store = createAbsencePostStore(database.db);

    expect(await store.exclusively(() => Promise.resolve("recorded"))).toBe("recorded");
  });
});
