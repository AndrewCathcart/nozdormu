import { type AbsencePostStore, maxAttempts } from "./absence-posts.ts";

interface PostState {
  readonly channelId: string;
  readonly version: number;
  readonly claimedAt: number;
  readonly attempts: number;
  readonly finishedVersion: number | undefined;
  readonly hasRows: boolean;
  readonly deleted: boolean;
  readonly replyId: string | undefined;
}

const claimLeaseMs = 5 * 60_000;

const byId = (a: string, b: string): number => (BigInt(a) < BigInt(b) ? -1 : 1);

export function createFakePostStore(): AbsencePostStore {
  const posts = new Map<string, PostState>();
  let lock: Promise<unknown> = Promise.resolve();
  const update = (messageId: string, change: Partial<PostState>): void => {
    const known = posts.get(messageId);
    if (known !== undefined) {
      posts.set(messageId, { ...known, ...change });
    }
  };
  return {
    claim: (messageId, channelId, version, now) => {
      const known = posts.get(messageId);
      const newer = known === undefined || known.version < version.getTime();
      const retry =
        known !== undefined &&
        known.version === version.getTime() &&
        known.finishedVersion !== known.version &&
        known.claimedAt < now.getTime() - claimLeaseMs &&
        known.attempts < maxAttempts;
      if (known?.deleted === true || (!newer && !retry)) {
        return Promise.resolve(undefined);
      }
      const attempts = retry ? known.attempts + 1 : 1;
      posts.set(messageId, {
        channelId: known?.channelId ?? channelId,
        version: version.getTime(),
        claimedAt: now.getTime(),
        attempts,
        finishedVersion: known?.finishedVersion,
        hasRows: known?.hasRows ?? false,
        deleted: false,
        replyId: known?.replyId,
      });
      return Promise.resolve(attempts);
    },
    isNewest: (messageId, version) => {
      const known = posts.get(messageId);
      return Promise.resolve(
        known !== undefined && !known.deleted && known.version === version.getTime(),
      );
    },
    finish: (messageId, version, hasRows) => {
      const known = posts.get(messageId);
      if (known !== undefined) {
        update(messageId, {
          hasRows,
          finishedVersion:
            known.version === version.getTime() ? known.version : known.finishedVersion,
        });
      }
      return Promise.resolve();
    },
    markDeleted: (messageId, channelId, at) => {
      const known = posts.get(messageId);
      posts.set(messageId, {
        channelId: known?.channelId ?? channelId,
        version: known?.version ?? at.getTime(),
        claimedAt: known?.claimedAt ?? at.getTime(),
        attempts: known?.attempts ?? 1,
        finishedVersion: known === undefined ? at.getTime() : known.finishedVersion,
        hasRows: known?.hasRows ?? false,
        deleted: true,
        replyId: known?.replyId,
      });
      return Promise.resolve({
        hasRows: known?.hasRows ?? false,
        replyId: known?.replyId,
        unfinished: known !== undefined && known.finishedVersion !== known.version,
      });
    },
    finishDelete: (messageId) => {
      const known = posts.get(messageId);
      update(messageId, {
        hasRows: false,
        replyId: undefined,
        finishedVersion: known?.version,
      });
      return Promise.resolve();
    },
    unfinishedDeletes: (channelId) =>
      Promise.resolve(
        [...posts]
          .filter(
            ([, state]) =>
              state.channelId === channelId &&
              state.deleted &&
              (state.hasRows ||
                state.replyId !== undefined ||
                state.finishedVersion !== state.version),
          )
          .map(([messageId]) => messageId)
          .toSorted(byId),
      ),
    postsBetween: (channelId, oldestId, newestId) =>
      Promise.resolve(
        [...posts]
          .filter(
            ([messageId, state]) =>
              state.channelId === channelId &&
              !state.deleted &&
              BigInt(messageId) >= BigInt(oldestId) &&
              BigInt(messageId) <= BigInt(newestId),
          )
          .map(([messageId]) => messageId)
          .toSorted(byId),
      ),
    replyOf: (messageId) => Promise.resolve(posts.get(messageId)?.replyId),
    rememberReply: (messageId, replyId) => {
      update(messageId, { replyId: replyId ?? undefined });
      return Promise.resolve();
    },
    exclusively: (work) => {
      const result = lock.then(work);
      lock = result.catch(() => undefined);
      return result;
    },
  };
}
