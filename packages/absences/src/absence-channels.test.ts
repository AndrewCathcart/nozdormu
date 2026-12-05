import { useTestDatabase } from "@nozdormu/db/testing";
import { describe, expect, it } from "vitest";
import { createAbsenceChannelStore } from "./absence-channels.ts";

const database = useTestDatabase();

describe("absence channel store", () => {
  it("starts watching a channel from the time it's first asked", async () => {
    const store = createAbsenceChannelStore(database.db);

    const since = await store.watchSince("300000000000000011", new Date("2026-12-05T10:00:00Z"));

    expect(since).toEqual(new Date("2026-12-05T10:00:00Z"));
  });

  it("keeps the first time when asked again later", async () => {
    const store = createAbsenceChannelStore(database.db);
    await store.watchSince("300000000000000012", new Date("2026-12-05T10:00:00Z"));

    const since = await store.watchSince("300000000000000012", new Date("2026-12-09T19:30:00Z"));

    expect(since).toEqual(new Date("2026-12-05T10:00:00Z"));
  });
});
