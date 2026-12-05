import { useTestDatabase } from "@nozdormu/db/testing";
import { describe, expect, it } from "vitest";
import { createAbsencePostStore } from "./absence-posts.ts";

const database = useTestDatabase();

const posted = new Date("2026-12-05T12:00:00Z");
const editedOnce = new Date("2026-12-05T12:01:00Z");
const editedTwice = new Date("2026-12-05T12:02:00Z");

describe("absence post store", () => {
  it("lets the first copy of a post's version be handled", async () => {
    const store = createAbsencePostStore(database.db);

    expect(await store.claim("500000000000000101", posted)).toBe(true);
  });

  it("turns away the same version a second time, such as from another copy of the bot", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000102", posted);

    expect(await store.claim("500000000000000102", posted)).toBe(false);
  });

  it("lets a newer version through and turns away an older one", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000103", editedOnce);

    expect([
      await store.claim("500000000000000103", posted),
      await store.claim("500000000000000103", editedTwice),
    ]).toEqual([false, true]);
  });

  it("knows whether a version is still the newest", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000104", posted);
    await store.claim("500000000000000104", editedOnce);

    expect([
      await store.isNewest("500000000000000104", posted),
      await store.isNewest("500000000000000104", editedOnce),
    ]).toEqual([false, true]);
  });

  it("treats a deleted post as having no newest version, and turns away later versions", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000105", posted);

    await store.markDeleted("500000000000000105", editedOnce);

    expect([
      await store.isNewest("500000000000000105", posted),
      await store.claim("500000000000000105", editedTwice),
    ]).toEqual([false, false]);
  });

  it("remembers a delete for a post it never handled", async () => {
    const store = createAbsencePostStore(database.db);

    await store.markDeleted("500000000000000106", posted);

    expect(await store.claim("500000000000000106", posted)).toBe(false);
  });

  it("runs one piece of exclusive work at a time, even across separate copies of the bot", async () => {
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

  it("gives back what the exclusive work returns", async () => {
    const store = createAbsencePostStore(database.db);

    expect(await store.exclusively(() => Promise.resolve("recorded"))).toBe("recorded");
  });

  it("has no reply for a post it hasn't replied to", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000107", posted);

    expect(await store.replyOf("500000000000000107")).toBeUndefined();
  });

  it("remembers its reply to a post, and forgets it", async () => {
    const store = createAbsencePostStore(database.db);
    await store.claim("500000000000000108", posted);

    await store.rememberReply("500000000000000108", "700000000000000108");
    const remembered = await store.replyOf("500000000000000108");
    await store.rememberReply("500000000000000108", null);

    expect([remembered, await store.replyOf("500000000000000108")]).toEqual([
      "700000000000000108",
      undefined,
    ]);
  });
});
