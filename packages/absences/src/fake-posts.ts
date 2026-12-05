import type { AbsencePostStore } from "./absence-posts.ts";

interface PostState {
  readonly version: number;
  readonly deleted: boolean;
  readonly replyId?: string | undefined;
}

export function createFakePostStore(): AbsencePostStore {
  const posts = new Map<string, PostState>();
  let lock: Promise<unknown> = Promise.resolve();
  return {
    claim: (messageId, version) => {
      const known = posts.get(messageId);
      if (known !== undefined && (known.deleted || known.version >= version.getTime())) {
        return Promise.resolve(false);
      }
      posts.set(messageId, { ...known, version: version.getTime(), deleted: false });
      return Promise.resolve(true);
    },
    isNewest: (messageId, version) => {
      const known = posts.get(messageId);
      return Promise.resolve(
        known !== undefined && !known.deleted && known.version === version.getTime(),
      );
    },
    markDeleted: (messageId, at) => {
      const known = posts.get(messageId);
      posts.set(messageId, { ...known, version: known?.version ?? at.getTime(), deleted: true });
      return Promise.resolve();
    },
    replyOf: (messageId) => Promise.resolve(posts.get(messageId)?.replyId),
    rememberReply: (messageId, replyId) => {
      const known = posts.get(messageId);
      if (known !== undefined) {
        posts.set(messageId, { ...known, replyId: replyId ?? undefined });
      }
      return Promise.resolve();
    },
    exclusively: (work) => {
      const result = lock.then(work);
      lock = result.catch(() => undefined);
      return result;
    },
  };
}
