import { absenceChannels, type Database } from "@nozdormu/db";
import { eq } from "drizzle-orm";

export interface AbsenceChannelStore {
  readonly watchSince: (channelId: string, now: Date) => Promise<Date>;
}

export function createAbsenceChannelStore(db: Database): AbsenceChannelStore {
  return {
    watchSince: async (channelId, now) => {
      await db
        .insert(absenceChannels)
        .values({ channelId, watchedSince: now })
        .onConflictDoNothing();
      const [row] = await db
        .select({ watchedSince: absenceChannels.watchedSince })
        .from(absenceChannels)
        .where(eq(absenceChannels.channelId, channelId));
      if (row === undefined) {
        throw new Error("The absences channel's start time wasn't stored.");
      }
      return row.watchedSince;
    },
  };
}
