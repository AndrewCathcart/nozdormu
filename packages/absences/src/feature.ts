import type { ChannelPost, ChannelPublisher, Feature, Logger } from "@nozdormu/core";
import type { AbsenceChannelStore } from "./absence-channels.ts";
import type { AbsenceReader } from "./absence-reader.ts";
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
  readonly publish: ChannelPublisher;
  readonly now: () => Date;
  readonly logger: Pick<Logger, "info" | "error">;
}

type Change = "posted" | "edited";

type Outcome =
  | { readonly outcome: "recorded"; readonly ranges: number }
  | { readonly outcome: "chat" | "unclear" | "not_on_roster" | "removed" };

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

const freshEditMs = 10 * 60_000;

function isAuthorEdit(post: ChannelPost, previousContent: string | undefined, now: Date): boolean {
  if (post.editedAt === null) {
    return false;
  }
  if (previousContent !== undefined) {
    return previousContent !== post.content;
  }
  return now.getTime() - post.editedAt.getTime() <= freshEditMs;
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

  const reply = (post: ChannelPost, content: string): Promise<void> =>
    deps.publish(deps.channelId, {
      content,
      message_reference: { message_id: post.id, fail_if_not_exists: true },
      allowed_mentions: { parse: [], replied_user: false },
    });

  const forgetEditedPost = async (post: ChannelPost, change: Change): Promise<number> =>
    change === "edited" ? deps.sheet.removeAbsences(post.id) : 0;

  const handle = async (post: ChannelPost, change: Change): Promise<Outcome> => {
    const reading = await deps.read(post.content, ukDay(post.createdAt));
    if (reading.kind === "not_absence") {
      if ((await forgetEditedPost(post, change)) > 0) {
        await reply(post, removedReply);
        return { outcome: "removed" };
      }
      return { outcome: "chat" };
    }
    if (reading.kind === "unclear") {
      await forgetEditedPost(post, change);
      await reply(post, unclearReply);
      return { outcome: "unclear" };
    }
    const player = await deps.sheet.findPlayer({
      id: post.author.id,
      nickname: post.nickname,
      globalName: post.author.globalName,
      username: post.author.username,
    });
    if (player === undefined) {
      await forgetEditedPost(post, change);
      await reply(post, notOnRosterReply);
      return { outcome: "not_on_roster" };
    }
    await deps.sheet.recordAbsences(post.id, player, reading.ranges);
    await reply(post, recordedReply(reading.ranges));
    return { outcome: "recorded", ranges: reading.ranges.length };
  };

  const handleInTurn = (post: ChannelPost, change: Change): Promise<void> =>
    inTurn(async () => {
      try {
        const since = await watchedSince(change === "posted" ? post.createdAt : deps.now());
        if (change === "edited" && post.createdAt < since) {
          return;
        }
        const result = await handle(post, change);
        deps.logger.info(
          { event: "absences.handled", messageId: post.id, change, ...result },
          "Handled an absences post",
        );
      } catch (error) {
        deps.logger.error(
          { event: "absences.failed", messageId: post.id, err: error },
          "Couldn't handle an absences post",
        );
        await reply(post, failedReply).catch((replyError: unknown) => {
          deps.logger.error(
            { event: "absences.reply_failed", messageId: post.id, err: replyError },
            "Couldn't say an absences post failed",
          );
        });
      }
    });

  return {
    watchers: [
      {
        channelId: deps.channelId,
        posted: (post) =>
          post.channelId !== deps.channelId || isIgnored(post)
            ? Promise.resolve()
            : handleInTurn(post, "posted"),
        edited: (post, previousContent) =>
          post.channelId !== deps.channelId ||
          isIgnored(post) ||
          !isAuthorEdit(post, previousContent, deps.now())
            ? Promise.resolve()
            : handleInTurn(post, "edited"),
        deleted: (deleted) =>
          deleted.channelId !== deps.channelId
            ? Promise.resolve()
            : inTurn(async () => {
                try {
                  const removed = await deps.sheet.removeAbsences(deleted.id);
                  deps.logger.info(
                    {
                      event: "absences.handled",
                      messageId: deleted.id,
                      change: "deleted",
                      removed,
                    },
                    "Handled an absences post",
                  );
                } catch (error) {
                  deps.logger.error(
                    { event: "absences.failed", messageId: deleted.id, err: error },
                    "Couldn't handle an absences post",
                  );
                }
              }),
      },
    ],
  };
}
