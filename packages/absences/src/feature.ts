import { createHash } from "node:crypto";
import type {
  ChannelPost,
  ChannelReplier,
  Feature,
  Logger,
  MemberNicknameReader,
  RecentChannelPostReader,
} from "@nozdormu/core";
import type { AbsenceChannelStore } from "./absence-channels.ts";
import { type AbsencePostStore, maxAttempts } from "./absence-posts.ts";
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
  readonly readRecentPosts: RecentChannelPostReader;
  readonly nicknameOf: MemberNicknameReader;
  readonly now: () => Date;
  readonly logger: Pick<Logger, "info" | "error">;
}

type Outcome =
  | { readonly outcome: "recorded"; readonly ranges: number; readonly reply: string }
  | { readonly outcome: "removed" | "unclear" | "not_on_roster"; readonly reply: string }
  | { readonly outcome: "chat" | "superseded" };

const checkIntervalMs = 2 * 60_000;
const discordNonceLength = 25;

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

function replyNonce(post: ChannelPost, version: Date): string {
  return createHash("sha256")
    .update(`${post.id}:${version.toISOString()}`)
    .digest("base64url")
    .slice(0, discordNonceLength);
}

function hasNoText(post: ChannelPost): boolean {
  return post.content.trim() === "";
}

function isIgnored(post: ChannelPost): boolean {
  return (
    post.author.bot ||
    post.fromWebhook ||
    post.system ||
    (hasNoText(post) && post.editedAt === null)
  );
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

  const logFailure = (messageId: string, error: unknown): void => {
    deps.logger.error(
      { event: "absences.failed", messageId, err: error },
      "Couldn't handle an absences post",
    );
  };

  const showReply = async (post: ChannelPost, version: Date, content: string): Promise<void> => {
    const earlier = await deps.posts.replyOf(post.id);
    if (earlier !== undefined && (await deps.replies.edit(deps.channelId, earlier, content))) {
      return;
    }
    const replyId = await deps.replies.reply(
      deps.channelId,
      post.id,
      content,
      replyNonce(post, version),
    );
    if (replyId !== undefined) {
      await deps.posts.rememberReply(post.id, replyId);
    }
  };

  const withdrawReply = async (messageId: string): Promise<void> => {
    const earlier = await deps.posts.replyOf(messageId);
    if (earlier !== undefined) {
      await deps.replies.remove(deps.channelId, earlier);
      await deps.posts.rememberReply(messageId, null);
    }
  };

  const readPost = (post: ChannelPost): Promise<AbsenceReading> =>
    hasNoText(post)
      ? Promise.resolve({ kind: "not_absence" })
      : deps.read(post.content, {
          written: ukDay(post.createdAt),
          ...(post.editedAt === null ? {} : { edited: ukDay(post.editedAt) }),
        });

  const changeSheet = async (post: ChannelPost, reading: AbsenceReading): Promise<Outcome> => {
    if (reading.kind === "absence") {
      const player = await deps.sheet.findPlayer({
        id: post.author.id,
        nickname: post.nickname,
        globalName: post.author.globalName,
        username: post.author.username,
      });
      if (player !== undefined) {
        await deps.sheet.recordAbsences(post.id, player, reading.ranges);
        return {
          outcome: "recorded",
          ranges: reading.ranges.length,
          reply: recordedReply(reading.ranges),
        };
      }
    }
    const removed = await deps.sheet.removeAbsences(post.id);
    if (reading.kind === "unclear") {
      return { outcome: "unclear", reply: unclearReply };
    }
    if (reading.kind === "absence") {
      return { outcome: "not_on_roster", reply: notOnRosterReply };
    }
    return removed > 0 ? { outcome: "removed", reply: removedReply } : { outcome: "chat" };
  };

  const handle = async (post: ChannelPost, version: Date, attempt: number): Promise<void> => {
    try {
      const result: Outcome = (await deps.posts.isNewest(post.id, version))
        ? await (async () => {
            const reading = await readPost(post);
            return deps.posts.exclusively(async (): Promise<Outcome> => {
              if (!(await deps.posts.isNewest(post.id, version))) {
                return { outcome: "superseded" };
              }
              const changed = await changeSheet(post, reading);
              if ("reply" in changed) {
                await showReply(post, version, changed.reply);
              } else {
                await withdrawReply(post.id);
              }
              await deps.posts.finish(post.id, version, changed.outcome === "recorded");
              return changed;
            });
          })()
        : { outcome: "superseded" };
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
    } catch (error) {
      logFailure(post.id, error);
      if (attempt < maxAttempts) {
        return;
      }
      await deps.posts
        .exclusively(async () => {
          if (await deps.posts.isNewest(post.id, version)) {
            await showReply(post, version, failedReply);
          }
        })
        .catch((replyError: unknown) => {
          deps.logger.error(
            { event: "absences.reply_failed", messageId: post.id, err: replyError },
            "Couldn't say an absences post failed",
          );
        });
    }
  };

  const take = async (
    post: ChannelPost,
    startingFrom: Date,
    lookUpNickname: boolean,
  ): Promise<void> => {
    if (post.channelId !== deps.channelId || isIgnored(post)) {
      return;
    }
    const version = post.editedAt ?? post.createdAt;
    let claimed: { readonly post: ChannelPost; readonly attempt: number } | undefined;
    try {
      const since = await watchedSince(startingFrom);
      const attempt =
        post.createdAt < since
          ? undefined
          : await deps.posts.claim(post.id, deps.channelId, version, deps.now());
      if (attempt !== undefined) {
        claimed = {
          post: lookUpNickname
            ? { ...post, nickname: await deps.nicknameOf(post.author.id) }
            : post,
          attempt,
        };
      }
    } catch (error) {
      logFailure(post.id, error);
      return;
    }
    if (claimed !== undefined) {
      const { attempt } = claimed;
      const claimedPost = claimed.post;
      await inTurn(() => handle(claimedPost, version, attempt));
    }
  };

  const cleanUpDeleted = (messageId: string): Promise<void> =>
    inTurn(async () => {
      try {
        const removed = await deps.posts.exclusively(async () => {
          const count = await deps.sheet.removeAbsences(messageId);
          await withdrawReply(messageId);
          await deps.posts.finishDelete(messageId);
          return count;
        });
        deps.logger.info(
          { event: "absences.handled", messageId, deleted: true, removed },
          "Handled an absences post",
        );
      } catch (error) {
        logFailure(messageId, error);
      }
    });

  const forget = async (messageId: string): Promise<void> => {
    try {
      const deleted = await deps.posts.markDeleted(messageId, deps.channelId, deps.now());
      if (deleted.hasRows || deleted.replyId !== undefined || deleted.unfinished) {
        await cleanUpDeleted(messageId);
      }
    } catch (error) {
      logFailure(messageId, error);
    }
  };

  const check = async (): Promise<void> => {
    const recent = await deps.readRecentPosts(deps.channelId);
    await watchedSince(deps.now());
    for (const post of recent) {
      await take(post, deps.now(), true);
    }
    const oldest = recent.at(0);
    const newest = recent.at(-1);
    let deletedWhileAway = 0;
    if (oldest !== undefined && newest !== undefined) {
      const stillThere = new Set(recent.map((post) => post.id));
      for (const messageId of await deps.posts.postsBetween(deps.channelId, oldest.id, newest.id)) {
        if (!stillThere.has(messageId)) {
          deletedWhileAway += 1;
          await forget(messageId);
        }
      }
    }
    const unfinished = await deps.posts.unfinishedDeletes(deps.channelId);
    for (const messageId of unfinished) {
      await cleanUpDeleted(messageId);
    }
    deps.logger.info(
      {
        event: "absences.checked",
        posts: recent.length,
        deletedWhileAway,
        deletesFinished: unfinished.length,
      },
      "Checked the absences channel",
    );
  };

  return {
    watchers: [
      {
        channelId: deps.channelId,
        seen: (post) => take(post, post.editedAt === null ? post.createdAt : deps.now(), false),
        deleted: (deleted) =>
          deleted.channelId === deps.channelId ? forget(deleted.id) : Promise.resolve(),
      },
    ],
    jobs: [{ name: "absences.check", intervalMs: checkIntervalMs, run: check }],
  };
}
