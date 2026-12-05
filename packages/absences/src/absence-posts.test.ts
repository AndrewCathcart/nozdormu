import { useTestDatabase } from "@nozdormu/db/testing";
import { describe, expect, it } from "vitest";
import { type AbsencePostStore, createAbsencePostStore } from "./absence-posts.ts";
import { createFakePostStore } from "./fake-posts.ts";

const database = useTestDatabase();

const channel = "300000000000000001";
const otherChannel = "300000000000000002";
const posted = new Date("2026-12-05T12:00:00Z");
const editedOnce = new Date("2026-12-05T12:01:00Z");
const editedTwice = new Date("2026-12-05T12:02:00Z");
const atMinutes = (minutes: number): Date => new Date(posted.getTime() + minutes * 60_000);

const stores: readonly [string, () => AbsencePostStore][] = [
  ["the Postgres store", () => createAbsencePostStore(database.db)],
  ["the in-memory stand-in used by the handler's tests", createFakePostStore],
];

describe.each(stores)("%s", (_, createStore) => {
  describe("claiming a post's version", () => {
    it("lets the first claim through as the first try", async () => {
      const store = createStore();

      expect(await store.claim("500000000000000101", channel, posted, atMinutes(0))).toBe(1);
    });

    it("turns away the same version while it's being handled, such as from another copy of the bot", async () => {
      const store = createStore();
      await store.claim("500000000000000102", channel, posted, atMinutes(0));

      expect(
        await store.claim("500000000000000102", channel, posted, atMinutes(4)),
      ).toBeUndefined();
    });

    it("lets a newer version through and turns away an older one", async () => {
      const store = createStore();
      await store.claim("500000000000000103", channel, editedOnce, atMinutes(1));

      expect([
        await store.claim("500000000000000103", channel, posted, atMinutes(2)),
        await store.claim("500000000000000103", channel, editedTwice, atMinutes(2)),
      ]).toEqual([undefined, 1]);
    });

    it("tries an unfinished version again once its claim is five minutes old", async () => {
      const store = createStore();
      await store.claim("500000000000000104", channel, posted, atMinutes(0));

      expect([
        await store.claim("500000000000000104", channel, posted, atMinutes(4.9)),
        await store.claim("500000000000000104", channel, posted, atMinutes(5.1)),
      ]).toEqual([undefined, 2]);
    });

    it("stops trying an unfinished version after three tries", async () => {
      const store = createStore();

      const tries = [
        await store.claim("500000000000000105", channel, posted, atMinutes(0)),
        await store.claim("500000000000000105", channel, posted, atMinutes(6)),
        await store.claim("500000000000000105", channel, posted, atMinutes(12)),
        await store.claim("500000000000000105", channel, posted, atMinutes(18)),
      ];

      expect(tries).toEqual([1, 2, 3, undefined]);
    });

    it("never tries a finished version again", async () => {
      const store = createStore();
      await store.claim("500000000000000106", channel, posted, atMinutes(0));

      await store.finish("500000000000000106", posted, true);

      expect(
        await store.claim("500000000000000106", channel, posted, atMinutes(10)),
      ).toBeUndefined();
    });

    it("only finishes the version it was given", async () => {
      const store = createStore();
      await store.claim("500000000000000107", channel, posted, atMinutes(0));
      await store.claim("500000000000000107", channel, editedOnce, atMinutes(1));

      await store.finish("500000000000000107", posted, true);

      expect(await store.claim("500000000000000107", channel, editedOnce, atMinutes(7))).toBe(2);
    });

    it("knows whether a version is still the newest", async () => {
      const store = createStore();
      await store.claim("500000000000000108", channel, posted, atMinutes(0));
      await store.claim("500000000000000108", channel, editedOnce, atMinutes(1));

      expect([
        await store.isNewest("500000000000000108", posted),
        await store.isNewest("500000000000000108", editedOnce),
      ]).toEqual([false, true]);
    });
  });

  describe("deleting a post", () => {
    it("says whether the post had rows and a reply", async () => {
      const store = createStore();
      await store.claim("500000000000000201", channel, posted, atMinutes(0));
      await store.rememberReply("500000000000000201", "700000000000000201");
      await store.finish("500000000000000201", posted, true);

      expect(await store.markDeleted("500000000000000201", channel, atMinutes(1))).toEqual({
        hasRows: true,
        replyId: "700000000000000201",
        unfinished: false,
      });
    });

    it("remembers rows written by a version that a newer one then replaced", async () => {
      const store = createStore();
      await store.claim("500000000000000202", channel, posted, atMinutes(0));
      await store.claim("500000000000000202", channel, editedOnce, atMinutes(1));

      await store.finish("500000000000000202", posted, true);

      expect(await store.markDeleted("500000000000000202", channel, atMinutes(2))).toEqual({
        hasRows: true,
        replyId: undefined,
        unfinished: true,
      });
    });

    it("says when the post's newest version was still being handled", async () => {
      const store = createStore();
      await store.claim("500000000000000203", channel, posted, atMinutes(0));

      expect(await store.markDeleted("500000000000000203", channel, atMinutes(1))).toEqual({
        hasRows: false,
        replyId: undefined,
        unfinished: true,
      });
    });

    it("makes the post's versions no longer the newest, and turns away later ones", async () => {
      const store = createStore();
      await store.claim("500000000000000204", channel, posted, atMinutes(0));

      await store.markDeleted("500000000000000204", channel, atMinutes(1));

      expect([
        await store.isNewest("500000000000000204", posted),
        await store.claim("500000000000000204", channel, editedTwice, atMinutes(2)),
      ]).toEqual([false, undefined]);
    });

    it("remembers a delete for a post it hasn't handled yet, with nothing to clean up", async () => {
      const store = createStore();

      const deleted = await store.markDeleted("500000000000000205", channel, atMinutes(0));

      expect(deleted).toEqual({ hasRows: false, replyId: undefined, unfinished: false });
      expect(
        await store.claim("500000000000000205", channel, posted, atMinutes(1)),
      ).toBeUndefined();
    });

    it("lists a deleted post whose last version never finished, since it may have rows, until the delete is finished", async () => {
      const store = createStore();
      await store.claim("500000000000000221", channel, posted, atMinutes(0));
      await store.markDeleted("500000000000000221", channel, atMinutes(1));
      const listed = await store.unfinishedDeletes(channel);

      await store.finishDelete("500000000000000221");

      expect([
        listed.includes("500000000000000221"),
        (await store.unfinishedDeletes(channel)).includes("500000000000000221"),
      ]).toEqual([true, false]);
    });

    it("lists deleted posts in the channel whose rows or reply are still there, until the delete is finished", async () => {
      const store = createStore();
      const ids = [
        "500000000000000211",
        "500000000000000212",
        "500000000000000213",
        "500000000000000214",
      ];
      const channelOf = (id: string): string =>
        id === "500000000000000214" ? otherChannel : channel;
      for (const id of ids) {
        await store.claim(id, channelOf(id), posted, atMinutes(0));
      }
      await store.finish("500000000000000211", posted, true);
      await store.rememberReply("500000000000000212", "700000000000000212");
      await store.finish("500000000000000212", posted, false);
      await store.finish("500000000000000213", posted, false);
      await store.finish("500000000000000214", posted, true);
      for (const id of ids) {
        await store.markDeleted(id, channelOf(id), atMinutes(1));
      }
      await store.finishDelete("500000000000000212");

      const unfinished = await store.unfinishedDeletes(channel);

      expect(unfinished.filter((id) => ids.includes(id))).toEqual(["500000000000000211"]);
    });
  });

  describe("listing posts", () => {
    it("lists the channel's posts not deleted between two message IDs, in ID order", async () => {
      const store = createStore();
      for (const id of [
        "500000000000000301",
        "500000000000000302",
        "500000000000000303",
        "500000000000000399",
        "50000000000000031",
      ]) {
        await store.claim(id, channel, posted, atMinutes(0));
      }
      await store.claim("500000000000000304", otherChannel, posted, atMinutes(0));
      await store.markDeleted("500000000000000302", channel, atMinutes(1));

      expect(await store.postsBetween(channel, "500000000000000301", "500000000000000350")).toEqual(
        ["500000000000000301", "500000000000000303"],
      );
    });
  });

  describe("the bot's replies", () => {
    it("has no reply for a post it hasn't replied to", async () => {
      const store = createStore();
      await store.claim("500000000000000401", channel, posted, atMinutes(0));

      expect(await store.replyOf("500000000000000401")).toBeUndefined();
    });

    it("remembers its reply to a post, and forgets it", async () => {
      const store = createStore();
      await store.claim("500000000000000402", channel, posted, atMinutes(0));

      await store.rememberReply("500000000000000402", "700000000000000402");
      const remembered = await store.replyOf("500000000000000402");
      await store.rememberReply("500000000000000402", null);

      expect([remembered, await store.replyOf("500000000000000402")]).toEqual([
        "700000000000000402",
        undefined,
      ]);
    });
  });

  it("gives back what exclusive work returns", async () => {
    const store = createStore();

    expect(await store.exclusively(() => Promise.resolve("recorded"))).toBe("recorded");
  });
});

describe("the Postgres store's exclusive work", () => {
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
});
