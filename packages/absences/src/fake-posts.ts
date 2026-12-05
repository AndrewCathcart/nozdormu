import type { AbsencePostStore } from "./absence-posts.ts";

interface PostState {
  readonly version: number;
  readonly deleted: boolean;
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
      posts.set(messageId, { version: version.getTime(), deleted: false });
      return Promise.resolve(true);
    },
    isNewest: (messageId, version) => {
      const known = posts.get(messageId);
      return Promise.resolve(
        known !== undefined && !known.deleted && known.version === version.getTime(),
      );
    },
    markDeleted: (messageId, at) => {
      posts.set(messageId, {
        version: posts.get(messageId)?.version ?? at.getTime(),
        deleted: true,
      });
      return Promise.resolve();
    },
    exclusively: (work) => {
      const result = lock.then(work);
      lock = result.catch(() => undefined);
      return result;
    },
  };
}
