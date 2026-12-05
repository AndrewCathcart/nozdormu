import Anthropic from "@anthropic-ai/sdk";
import {
  type AbsenceChannelStore,
  type AbsencePostStore,
  type AbsenceReader,
  type AbsenceSheet,
  createAbsenceChannelStore,
  createAbsenceFeature,
  createAbsencePostStore,
  createAbsenceSheet,
  createClaudeAbsenceReader,
  createGoogleSheetsApi,
} from "@nozdormu/absences";
import {
  createBluePostsFeature,
  createForumReader,
  createSeenPostStore,
  type ForumReader,
  type SeenPostStore,
} from "@nozdormu/blueposts";
import {
  type ChannelCountdownStore,
  createCalendarFeature,
  createChannelCountdownFeature,
  createChannelCountdownStore,
  createPostedReminderStore,
  foreverMilestones,
  type PostedReminderStore,
} from "@nozdormu/calendar";
import {
  type ChannelNamer,
  type ChannelPublisher,
  type ChannelReplier,
  createChannelNamer,
  createChannelPublisher,
  createChannelReplier,
  createMemberNicknameReader,
  createRecentChannelPostReader,
  createRecentPostReader,
  type Feature,
  type Logger,
  type MemberNicknameReader,
  type RecentChannelPostReader,
  type RecentPostReader,
  type ScheduledJob,
} from "@nozdormu/core";
import type { Database } from "@nozdormu/db";
import {
  createDungeonFeature,
  createDungeonStore,
  createSpyglassReader,
  type DungeonStore,
  type SpyglassReader,
} from "@nozdormu/dungeons";
import {
  createGameDataFeature,
  createGameDataStore,
  createWagoSource,
  foreverProduct,
  type GameDataSource,
  type GameDataStore,
} from "@nozdormu/gamedata";
import {
  type ChatReader,
  createClaudeWriter,
  createDigestFeature,
  createDiscordChatReader,
  createOpenAiIllustrator,
  type DigestWriter,
  type Illustrator,
} from "@nozdormu/digest";
import { createPingFeature } from "@nozdormu/ping";
import {
  createSeenVideoStore,
  createYouTubeFeature,
  type FeedReader,
  readFeedOverHttp,
  type SeenVideoStore,
  watchedChannels,
} from "@nozdormu/youtube";
import type { REST } from "discord.js";
import type { Config } from "./config.ts";

// The forum whose staff posts go in the Forever news channel, the feed name its seen posts are
// stored under, and the staff groups whose posts are read: its Blizzard tracker, and its developers,
// most of whom the tracker leaves out.
const euForums = {
  address: "https://eu.forums.blizzard.com/en/wow",
  feed: "eu-forums",
  groups: ["blizzard-tracker", "wow-developer"],
};

// What the features need from the outside world. The bot passes the real ones; `pnpm job
// --dry-run` swaps in versions that print instead of posting or writing.
export interface FeatureDeps {
  readonly config: Config;
  readonly publish: ChannelPublisher;
  readonly replies: ChannelReplier;
  readonly recentPosts: RecentPostReader;
  readonly seenVideos: SeenVideoStore;
  readonly readFeed: FeedReader;
  readonly gameDataStore: GameDataStore;
  readonly gameDataSource: GameDataSource;
  readonly readChat: ChatReader;
  readonly writeDigest: DigestWriter;
  readonly drawIllustration: Illustrator;
  readonly now: () => Date;
  readonly readStaffPosts: ForumReader;
  readonly seenStaffPosts: SeenPostStore;
  readonly logger: Pick<Logger, "info" | "warn" | "error">;
  readonly postedReminders: PostedReminderStore;
  readonly channelNames: ChannelNamer;
  readonly channelCountdowns: ChannelCountdownStore;
  readonly readSpyglass: SpyglassReader;
  readonly dungeonStore: DungeonStore;
  readonly readAbsence: AbsenceReader;
  readonly absenceSheet: AbsenceSheet;
  readonly absenceChannels: AbsenceChannelStore;
  readonly absencePosts: AbsencePostStore;
  readonly readRecentChannelPosts: RecentChannelPostReader;
  readonly memberNicknames: MemberNicknameReader;
}

export function createFeatureDeps(
  config: Config,
  db: Database,
  rest: REST,
  logger: Pick<Logger, "info" | "warn" | "error">,
): FeatureDeps {
  const anthropic = new Anthropic({ apiKey: config.anthropic.apiKey, maxRetries: 4 });
  return {
    config,
    logger,
    publish: createChannelPublisher(rest),
    replies: createChannelReplier(rest),
    recentPosts: createRecentPostReader(rest),
    seenVideos: createSeenVideoStore(db),
    readFeed: readFeedOverHttp,
    gameDataStore: createGameDataStore(db),
    gameDataSource: createWagoSource({ fetch, product: foreverProduct }),
    readChat: createDiscordChatReader({ rest, guildId: config.discord.guildId, logger }),
    writeDigest: createClaudeWriter({ client: anthropic, logger }),
    drawIllustration: createOpenAiIllustrator({ fetch, apiKey: config.openai.apiKey, logger }),
    now: () => new Date(),
    readStaffPosts: createForumReader({ fetch, forum: euForums.address }),
    seenStaffPosts: createSeenPostStore(db),
    postedReminders: createPostedReminderStore(db),
    channelNames: createChannelNamer(rest),
    channelCountdowns: createChannelCountdownStore(db),
    readSpyglass: createSpyglassReader({ fetch }),
    dungeonStore: createDungeonStore(db),
    readAbsence: createClaudeAbsenceReader({ client: anthropic, logger }),
    absenceSheet: createAbsenceSheet({
      api: createGoogleSheetsApi({
        fetch,
        key: config.absences.serviceAccountKey,
        now: () => new Date(),
      }),
      spreadsheetId: config.absences.officerSheetId,
    }),
    absenceChannels: createAbsenceChannelStore(db),
    absencePosts: createAbsencePostStore(db),
    readRecentChannelPosts: createRecentChannelPostReader(rest),
    memberNicknames: createMemberNicknameReader(rest, config.discord.guildId),
  };
}

// Every feature the bot runs.
export function createFeatures(deps: FeatureDeps): Feature[] {
  return [
    createPingFeature(),
    createYouTubeFeature({
      channels: watchedChannels,
      alertChannelId: deps.config.youtube.alertChannelId,
      readFeed: deps.readFeed,
      seenVideos: deps.seenVideos,
      publish: deps.publish,
      recentPosts: deps.recentPosts,
      logger: deps.logger,
    }),
    createGameDataFeature({
      store: deps.gameDataStore,
      source: deps.gameDataSource,
      logger: deps.logger,
    }),
    createDigestFeature({
      channelIds: deps.config.digest.channelIds,
      postChannelId: deps.config.digest.postChannelId,
      readChat: deps.readChat,
      write: deps.writeDigest,
      draw: deps.drawIllustration,
      publish: deps.publish,
      now: deps.now,
      logger: deps.logger,
    }),
    createBluePostsFeature({
      newsChannelId: deps.config.foreverNews.channelId,
      feed: euForums.feed,
      groups: euForums.groups,
      readPosts: deps.readStaffPosts,
      seenPosts: deps.seenStaffPosts,
      publish: deps.publish,
      recentPosts: deps.recentPosts,
      logger: deps.logger,
    }),
    createCalendarFeature({
      newsChannelId: deps.config.foreverNews.channelId,
      milestones: foreverMilestones,
      now: deps.now,
      posted: deps.postedReminders,
      publish: deps.publish,
      logger: deps.logger,
    }),
    createChannelCountdownFeature({
      newsChannelId: deps.config.foreverNews.channelId,
      milestones: foreverMilestones,
      now: deps.now,
      countdowns: deps.channelCountdowns,
      channelNames: deps.channelNames,
      logger: deps.logger,
    }),
    createDungeonFeature({
      readSpyglass: deps.readSpyglass,
      store: deps.dungeonStore,
      logger: deps.logger,
    }),
    createAbsenceFeature({
      channelId: deps.config.absences.channelId,
      read: deps.readAbsence,
      sheet: deps.absenceSheet,
      watchedChannels: deps.absenceChannels,
      posts: deps.absencePosts,
      replies: deps.replies,
      readRecentPosts: deps.readRecentChannelPosts,
      nicknameOf: deps.memberNicknames,
      now: deps.now,
      logger: deps.logger,
    }),
  ];
}

export function scheduledJobs(features: readonly Feature[]): ScheduledJob[] {
  return features.flatMap((feature) => feature.jobs ?? []);
}
