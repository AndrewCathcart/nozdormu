import type { ChannelPost, ChannelReplier, Feature, Logger } from "@nozdormu/core";
import type { AbsenceChannelStore } from "./absence-channels.ts";
import type { AbsencePostStore } from "./absence-posts.ts";
import type { AbsenceReader, AbsenceReading } from "./absence-reader.ts";
import type { AbsenceSheet } from "./absence-sheet.ts";
import {
  failedReply,
  notOnRosterReply,
  recordedReply,
  removedReply,
  unclearReply,
} from "./replies.ts";

export interface AbsenceFeatureDeps {
  readonly channelId: string;
  readonly read: AbsenceReader;
  readonly sheet: AbsenceSheet;
  readonly watchedChannels: AbsenceChannelStore;
  readonly posts: AbsencePostStore;
  readonly replies: ChannelReplier;
  readonly now: () => Date;
  readonly logger: Pick<Logger, "info" | "error">;
}

type Outcome =
  | { readonly outcome: "recorded"; readonly ranges: number; readonly reply: string }
  | { readonly outcome: "removed" | "unclear" | "not_on_roster"; readonly reply: string }
  | { readonly outcome: "chat" | "superseded" };

const ukDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function ukDay(time: Date): string {
  const parts = ukDate.formatToParts(time);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function isIgnored(post: ChannelPost): boolean {
  return post.author.bot || post.fromWebhook || post.system || post.content.trim() === "";
}

export function createAbsenceFeature(deps: AbsenceFeatureDeps): Feature {
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  };

  let watching: Promise<Date> | undefined;
  const watchedSince = (startingFrom: Date): Promise<Date> => {
    watching ??= deps.watchedChannels
      .watchSince(deps.channelId, startingFrom)
      .catch((error: unknown) => {
        watching = undefined;
        throw error;
      });
    return watching;
  };

  const showReply = async (post: ChannelPost, content: string): Promise<void> => {
    const earlier = await deps.posts.replyOf(post.id);
    if (earlier !== undefined && (await deps.replies.edit(deps.channelId, earlier, content))) {
      return;
    }
    const replyId = await deps.replies.reply(deps.channelId, post.id, content);
    if (replyId !== undefined) {
      await deps.posts.rememberReply(post.id, replyId);
    }
  };

  const withdrawReply = async (postId: string): Promise<void> => {
    const earlier = await deps.posts.replyOf(postId);
    if (earlier !== undefined) {
      await deps.replies.remove(deps.channelId, earlier);
      await deps.posts.rememberReply(postId, null);
    }
  };

  const changeSheet = (post: ChannelPost, version: Date, reading: AbsenceReading) =>
    deps.posts.exclusively(async (): Promise<Outcome> => {
      if (!(await deps.posts.isNewest(post.id, version))) {
        return { outcome: "superseded" };
      }
      const removeEarlierRows = async (): Promise<number> =>
        post.editedAt === null ? 0 : deps.sheet.removeAbsences(post.id);
      if (reading.kind === "not_absence") {
        return (await removeEarlierRows()) > 0
          ? { outcome: "removed", reply: removedReply }
          : { outcome: "chat" };
      }
      if (reading.kind === "unclear") {
        await removeEarlierRows();
        return { outcome: "unclear", reply: unclearReply };
      }
      const player = await deps.sheet.findPlayer({
        id: post.author.id,
        nickname: post.nickname,
        globalName: post.author.globalName,
        username: post.author.username,
      });
      if (player === undefined) {
        await removeEarlierRows();
        return { outcome: "not_on_roster", reply: notOnRosterReply };
      }
      await deps.sheet.recordAbsences(post.id, player, reading.ranges);
      return {
        outcome: "recorded",
        ranges: reading.ranges.length,
        reply: recordedReply(reading.ranges),
      };
    });

  const handle = async (post: ChannelPost, version: Date): Promise<void> => {
    const result: Outcome = (await deps.posts.isNewest(post.id, version))
      ? await changeSheet(post, version, await deps.read(post.content, ukDay(post.createdAt)))
      : { outcome: "superseded" };
    if ("reply" in result) {
      await showReply(post, result.reply);
    } else if (result.outcome === "chat") {
      await withdrawReply(post.id);
    }
    deps.logger.info(
      {
        event: "absences.handled",
        messageId: post.id,
        edited: post.editedAt !== null,
        outcome: result.outcome,
        ...(result.outcome === "recorded" ? { ranges: result.ranges } : {}),
      },
      "Handled an absences post",
    );
  };

  const take = async (post: ChannelPost, startingFrom: Date): Promise<void> => {
    if (post.channelId !== deps.channelId || isIgnored(post)) {
      return;
    }
    try {
      const since = await watchedSince(startingFrom);
      const version = post.editedAt ?? post.createdAt;
      if (post.createdAt < since || !(await deps.posts.claim(post.id, version))) {
        return;
      }
      await inTurn(() => handle(post, version));
    } catch (error) {
      deps.logger.error(
        { event: "absences.failed", messageId: post.id, err: error },
        "Couldn't handle an absences post",
      );
      await showReply(post, failedReply).catch((replyError: unknown) => {
        deps.logger.error(
          { event: "absences.reply_failed", messageId: post.id, err: replyError },
          "Couldn't say an absences post failed",
        );
      });
    }
  };

  return {
    watchers: [
      {
        channelId: deps.channelId,
        started: async (recentPosts) => {
          await watchedSince(deps.now());
          const oldestFirst = recentPosts.toSorted(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
          );
          for (const post of oldestFirst) {
            await take(post, deps.now());
          }
        },
        seen: (post) => take(post, post.editedAt === null ? post.createdAt : deps.now()),
        deleted: async (deleted) => {
          if (deleted.channelId !== deps.channelId) {
            return;
          }
          try {
            await deps.posts.markDeleted(deleted.id, deps.now());
            await inTurn(async () => {
              const removed = await deps.posts.exclusively(() =>
                deps.sheet.removeAbsences(deleted.id),
              );
              await withdrawReply(deleted.id);
              deps.logger.info(
                { event: "absences.handled", messageId: deleted.id, deleted: true, removed },
                "Handled an absences post",
              );
            });
          } catch (error) {
            deps.logger.error(
              { event: "absences.failed", messageId: deleted.id, err: error },
              "Couldn't handle an absences post",
            );
          }
        },
      },
    ],
  };
}
