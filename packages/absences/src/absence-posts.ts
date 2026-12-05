import { absencePosts, type Database } from "@nozdormu/db";
import { and, eq, lt, sql } from "drizzle-orm";

export interface AbsencePostStore {
  readonly claim: (messageId: string, version: Date) => Promise<boolean>;
  readonly isNewest: (messageId: string, version: Date) => Promise<boolean>;
  readonly markDeleted: (messageId: string, at: Date) => Promise<void>;
  readonly exclusively: <T>(work: () => Promise<T>) => Promise<T>;
  readonly replyOf: (messageId: string) => Promise<string | undefined>;
  readonly rememberReply: (messageId: string, replyId: string | null) => Promise<void>;
}

const sheetLockKey = 2_026_120_551;

export function createAbsencePostStore(db: Database): AbsencePostStore {
  return {
    claim: async (messageId, version) => {
      const rows = await db
        .insert(absencePosts)
        .values({ messageId, version })
        .onConflictDoUpdate({
          target: absencePosts.messageId,
          set: { version },
          setWhere: sql`${eq(absencePosts.deleted, false)} and ${lt(absencePosts.version, version)}`,
        })
        .returning({ messageId: absencePosts.messageId });
      return rows.length === 1;
    },
    isNewest: async (messageId, version) => {
      const [row] = await db
        .select({ messageId: absencePosts.messageId })
        .from(absencePosts)
        .where(
          and(
            eq(absencePosts.messageId, messageId),
            eq(absencePosts.version, version),
            eq(absencePosts.deleted, false),
          ),
        );
      return row !== undefined;
    },
    markDeleted: async (messageId, at) => {
      await db
        .insert(absencePosts)
        .values({ messageId, version: at, deleted: true })
        .onConflictDoUpdate({ target: absencePosts.messageId, set: { deleted: true } });
    },
    replyOf: async (messageId) => {
      const [row] = await db
        .select({ replyId: absencePosts.replyId })
        .from(absencePosts)
        .where(eq(absencePosts.messageId, messageId));
      return row?.replyId ?? undefined;
    },
    rememberReply: async (messageId, replyId) => {
      await db.update(absencePosts).set({ replyId }).where(eq(absencePosts.messageId, messageId));
    },
    exclusively: (work) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${sheetLockKey})`);
        return work();
      }),
  };
}
