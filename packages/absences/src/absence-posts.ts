import { absencePosts, type Database } from "@nozdormu/db";
import { and, asc, eq, lt, or, sql } from "drizzle-orm";

export interface DeletedPost {
  readonly hasRows: boolean;
  readonly replyId: string | undefined;
  readonly unfinished: boolean;
}

export interface AbsencePostStore {
  readonly claim: (messageId: string, version: Date, now: Date) => Promise<boolean>;
  readonly isNewest: (messageId: string, version: Date) => Promise<boolean>;
  readonly finish: (messageId: string, version: Date, hasRows: boolean) => Promise<void>;
  readonly markDeleted: (messageId: string, at: Date) => Promise<DeletedPost>;
  readonly finishDelete: (messageId: string) => Promise<void>;
  readonly unfinishedDeletes: () => Promise<string[]>;
  readonly postsBetween: (oldestId: string, newestId: string) => Promise<string[]>;
  readonly replyOf: (messageId: string) => Promise<string | undefined>;
  readonly rememberReply: (messageId: string, replyId: string | null) => Promise<void>;
  readonly exclusively: <T>(work: () => Promise<T>) => Promise<T>;
}

const claimLeaseMs = 5 * 60_000;
const maxAttempts = 3;
const sheetLockKey = 2_026_120_551;

export function createAbsencePostStore(db: Database): AbsencePostStore {
  return {
    claim: async (messageId, version, now) => {
      const leaseExpiredBefore = new Date(now.getTime() - claimLeaseMs);
      const rows = await db
        .insert(absencePosts)
        .values({ messageId, version, claimedAt: now })
        .onConflictDoUpdate({
          target: absencePosts.messageId,
          set: {
            version,
            claimedAt: now,
            attempts: sql`case when ${absencePosts.version} = excluded.version then ${absencePosts.attempts} + 1 else 1 end`,
          },
          setWhere: sql`not ${absencePosts.deleted} and (
            ${absencePosts.version} < excluded.version
            or (
              ${absencePosts.version} = excluded.version
              and ${absencePosts.finishedVersion} is distinct from ${absencePosts.version}
              and ${lt(absencePosts.claimedAt, leaseExpiredBefore)}
              and ${lt(absencePosts.attempts, maxAttempts)}
            )
          )`,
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
    finish: async (messageId, version, hasRows) => {
      await db
        .update(absencePosts)
        .set({ finishedVersion: version, hasRows })
        .where(and(eq(absencePosts.messageId, messageId), eq(absencePosts.version, version)));
    },
    markDeleted: async (messageId, at) => {
      const [row] = await db
        .insert(absencePosts)
        .values({ messageId, version: at, claimedAt: at, finishedVersion: at, deleted: true })
        .onConflictDoUpdate({ target: absencePosts.messageId, set: { deleted: true } })
        .returning({
          hasRows: absencePosts.hasRows,
          replyId: absencePosts.replyId,
          unfinished: sql<boolean>`${absencePosts.finishedVersion} is distinct from ${absencePosts.version}`,
        });
      return {
        hasRows: row?.hasRows ?? false,
        replyId: row?.replyId ?? undefined,
        unfinished: row?.unfinished ?? false,
      };
    },
    finishDelete: async (messageId) => {
      await db
        .update(absencePosts)
        .set({ hasRows: false, replyId: null })
        .where(eq(absencePosts.messageId, messageId));
    },
    unfinishedDeletes: async () => {
      const rows = await db
        .select({ messageId: absencePosts.messageId })
        .from(absencePosts)
        .where(
          and(
            eq(absencePosts.deleted, true),
            or(eq(absencePosts.hasRows, true), sql`${absencePosts.replyId} is not null`),
          ),
        )
        .orderBy(asc(absencePosts.messageId));
      return rows.map((row) => row.messageId);
    },
    postsBetween: async (oldestId, newestId) => {
      const rows = await db
        .select({ messageId: absencePosts.messageId })
        .from(absencePosts)
        .where(
          and(
            eq(absencePosts.deleted, false),
            sql`${absencePosts.messageId}::numeric between ${oldestId}::numeric and ${newestId}::numeric`,
          ),
        )
        .orderBy(sql`${absencePosts.messageId}::numeric`);
      return rows.map((row) => row.messageId);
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
