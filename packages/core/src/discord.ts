import {
  InteractionResponseType,
  Routes,
  type RESTPatchAPIChannelJSONBody,
  type RESTPostAPIChannelMessageJSONBody,
  type RESTPostAPIInteractionCallbackJSONBody,
} from "discord-api-types/v10";
import {
  type Client,
  DiscordAPIError,
  Events,
  type Message,
  type RawFile,
  type REST,
} from "discord.js";
import type { Logger } from "pino";
import { z } from "zod";
import type { GuildTarget } from "./command-registration.ts";
import type { ChannelPost, ChannelWatcher, CommandDefinition } from "./feature.ts";
import type { Registry } from "./registry.ts";

// Bulk-overwrites the guild's commands, so commands removed from the code disappear from Discord too.
export async function registerGuildCommands(
  rest: REST,
  target: GuildTarget,
  definitions: readonly CommandDefinition[],
): Promise<void> {
  await rest.put(Routes.applicationGuildCommands(target.applicationId, target.guildId), {
    body: definitions,
  });
}

// Sends every slash command to the registry and replies with whatever it returns, answers
// autocomplete requests with the registry's suggestions, and answers button presses by updating
// the message the button is on, or with a new reply.
export function routeInteractions(
  client: Client,
  rest: REST,
  registry: Registry,
  logger: Pick<Logger, "info" | "error">,
): void {
  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction.isAutocomplete()) {
      const { commandName, id, token } = interaction;
      const focused = interaction.options.getFocused(true);
      registry
        .autocomplete({ commandName, optionName: focused.name, value: focused.value })
        .then(async (choices) => {
          const body = {
            type: InteractionResponseType.ApplicationCommandAutocompleteResult,
            data: { choices: [...choices] },
          } satisfies RESTPostAPIInteractionCallbackJSONBody;
          await rest.post(Routes.interactionCallback(id, token), { body, auth: false });
        })
        .catch((error: unknown) => {
          logger.error(
            { event: "autocomplete.reply_failed", commandName, err: error },
            "Couldn't send suggestions",
          );
        });
      return;
    }
    if (interaction.isButton()) {
      const { customId, id, token } = interaction;
      const startedAt = performance.now();
      registry
        .press({ customId })
        .then(async (result) => {
          const body = {
            type:
              result.response.kind === "update"
                ? InteractionResponseType.UpdateMessage
                : InteractionResponseType.ChannelMessageWithSource,
            data: result.response.message,
          } satisfies RESTPostAPIInteractionCallbackJSONBody;
          await rest.post(Routes.interactionCallback(id, token), { body, auth: false });
          logger.info(
            {
              event: "button.handled",
              commandName: result.commandName,
              outcome: result.kind,
              durationMs: Math.round(performance.now() - startedAt),
            },
            "Button press handled",
          );
        })
        .catch((error: unknown) => {
          logger.error({ event: "button.reply_failed", err: error }, "Couldn't answer a button");
        });
      return;
    }
    if (!interaction.isChatInputCommand()) {
      return;
    }
    const { commandName, id, token } = interaction;
    const options = new Map(
      interaction.options.data.flatMap((option) =>
        option.value === undefined ? [] : [[option.name, option.value] as const],
      ),
    );
    const startedAt = performance.now();
    registry
      .dispatch({ commandName, options })
      .then(async (result) => {
        const body = {
          type: InteractionResponseType.ChannelMessageWithSource,
          data: result.reply,
        } satisfies RESTPostAPIInteractionCallbackJSONBody;
        await rest.post(Routes.interactionCallback(id, token), { body, auth: false });
        logger.info(
          {
            event: "command.handled",
            commandName,
            outcome: result.kind,
            durationMs: Math.round(performance.now() - startedAt),
          },
          "Command handled",
        );
      })
      .catch((error: unknown) => {
        logger.error({ event: "command.reply_failed", commandName, err: error }, "Couldn't reply");
      });
  });
}

function channelPostOf(message: Message): ChannelPost {
  return {
    id: message.id,
    channelId: message.channelId,
    content: message.content,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    author: {
      id: message.author.id,
      username: message.author.username,
      globalName: message.author.globalName,
      bot: message.author.bot,
    },
    nickname: message.member?.nickname ?? null,
    fromWebhook: message.webhookId !== null,
    system: message.system,
  };
}

export type RecentChannelPostReader = (channelId: string) => Promise<ChannelPost[]>;

const channelPostLimit = 100;
const unknownMemberCode = 10007;
const userMessageTypes = new Set([0, 19]);

const apiChannelPost = z.object({
  id: z.string(),
  channel_id: z.string(),
  content: z.string(),
  timestamp: z.string(),
  edited_timestamp: z.string().nullable(),
  type: z.number(),
  webhook_id: z.string().optional(),
  author: z.object({
    id: z.string(),
    username: z.string(),
    global_name: z.string().nullable().optional(),
    bot: z.boolean().optional(),
  }),
});
const apiMember = z.object({ nick: z.string().nullable().optional() });

export function createRecentChannelPostReader(
  rest: Pick<REST, "get">,
  guildId: string,
): RecentChannelPostReader {
  const nicknameOf = async (userId: string): Promise<string | null> => {
    try {
      return apiMember.parse(await rest.get(Routes.guildMember(guildId, userId))).nick ?? null;
    } catch (error) {
      if (error instanceof DiscordAPIError && error.code === unknownMemberCode) {
        return null;
      }
      throw error;
    }
  };
  return async (channelId) => {
    const posts = z.array(apiChannelPost).parse(
      await rest.get(Routes.channelMessages(channelId), {
        query: new URLSearchParams({ limit: String(channelPostLimit) }),
      }),
    );
    const isPerson = (post: z.infer<typeof apiChannelPost>): boolean =>
      post.author.bot !== true && post.webhook_id === undefined && userMessageTypes.has(post.type);
    const nicknames = new Map<string, string | null>();
    for (const post of posts.filter(isPerson)) {
      if (!nicknames.has(post.author.id)) {
        nicknames.set(post.author.id, await nicknameOf(post.author.id));
      }
    }
    return posts
      .map((post): ChannelPost => ({
        id: post.id,
        channelId: post.channel_id,
        content: post.content,
        createdAt: new Date(post.timestamp),
        editedAt: post.edited_timestamp === null ? null : new Date(post.edited_timestamp),
        author: {
          id: post.author.id,
          username: post.author.username,
          globalName: post.author.global_name ?? null,
          bot: post.author.bot ?? false,
        },
        nickname: nicknames.get(post.author.id) ?? null,
        fromWebhook: post.webhook_id !== undefined,
        system: !userMessageTypes.has(post.type),
      }))
      .toSorted((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  };
}

export function routeChannelPosts(
  client: Client,
  watchers: readonly ChannelWatcher[],
  logger: Pick<Logger, "error">,
): void {
  const watcherOf = (channelId: string): ChannelWatcher | undefined =>
    watchers.find((watcher) => watcher.channelId === channelId);
  const failed =
    (messageId: string) =>
    (error: unknown): void => {
      logger.error(
        { event: "channel_post.failed", messageId, err: error },
        "Couldn't pass on a channel post",
      );
    };

  client.on(Events.MessageCreate, (message) => {
    watcherOf(message.channelId)?.seen(channelPostOf(message)).catch(failed(message.id));
  });
  client.on(Events.MessageUpdate, (_previous, updated) => {
    watcherOf(updated.channelId)?.seen(channelPostOf(updated)).catch(failed(updated.id));
  });
  client.on(Events.MessageDelete, (message) => {
    watcherOf(message.channelId)
      ?.deleted({ id: message.id, channelId: message.channelId })
      .catch(failed(message.id));
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    const watcher = watcherOf(channel.id);
    for (const id of messages.keys()) {
      watcher?.deleted({ id, channelId: channel.id }).catch(failed(id));
    }
  });
}

export type ChannelMessage = RESTPostAPIChannelMessageJSONBody;

// Posts a message in a channel through Discord's REST API, uploading any files with it.
export type ChannelPublisher = (
  channelId: string,
  message: ChannelMessage,
  files?: readonly RawFile[],
) => Promise<void>;

// Discord allows about 5 messages per 5 seconds in a channel. Posts go out one at a time with this
// gap after each, so a batch (say, several staff posts after downtime) never bursts.
const postGapMs = 1_500;

function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, postGapMs));
}

export function createChannelPublisher(rest: Pick<REST, "post">): ChannelPublisher {
  let ready = Promise.resolve();
  return async (channelId, message, files = []) => {
    const posted = ready.then(() =>
      rest.post(Routes.channelMessages(channelId), {
        body: message,
        ...(files.length > 0 ? { files: [...files] } : {}),
      }),
    );
    ready = posted.then(pause, pause);
    await posted;
  };
}

export interface ChannelReplier {
  readonly reply: (
    channelId: string,
    postId: string,
    content: string,
  ) => Promise<string | undefined>;
  readonly edit: (channelId: string, replyId: string, content: string) => Promise<boolean>;
  readonly remove: (channelId: string, replyId: string) => Promise<void>;
}

const unknownMessageCode = 10008;
const invalidFormBodyCode = 50035;
const noPings = {
  parse: [],
  replied_user: false,
} satisfies RESTPostAPIChannelMessageJSONBody["allowed_mentions"];
const postedMessage = z.object({ id: z.string() });
const referenceProblems = z.object({
  errors: z.object({
    message_reference: z.record(z.string(), z.array(z.object({ code: z.string() }))),
  }),
});

function isReplyToDeletedPost(error: unknown): boolean {
  if (!(error instanceof DiscordAPIError) || error.code !== invalidFormBodyCode) {
    return false;
  }
  const parsed = referenceProblems.safeParse(error.rawError);
  return (
    parsed.success &&
    Object.values(parsed.data.errors.message_reference)
      .flat()
      .some((problem) => problem.code === "MESSAGE_REFERENCE_UNKNOWN_MESSAGE")
  );
}

function isGone(error: unknown): boolean {
  return error instanceof DiscordAPIError && error.code === unknownMessageCode;
}

export function createChannelReplier(
  rest: Pick<REST, "post" | "patch" | "delete">,
): ChannelReplier {
  let ready = Promise.resolve();
  const paced = <T>(send: () => Promise<T>): Promise<T> => {
    const sent = ready.then(send);
    ready = sent.then(pause, pause);
    return sent;
  };
  return {
    reply: async (channelId, postId, content) => {
      try {
        const posted = await paced(() =>
          rest.post(Routes.channelMessages(channelId), {
            body: {
              content,
              message_reference: { message_id: postId, fail_if_not_exists: true },
              allowed_mentions: noPings,
            } satisfies RESTPostAPIChannelMessageJSONBody,
          }),
        );
        return postedMessage.parse(posted).id;
      } catch (error) {
        if (isReplyToDeletedPost(error)) {
          return undefined;
        }
        throw error;
      }
    },
    edit: async (channelId, replyId, content) => {
      try {
        await paced(() =>
          rest.patch(Routes.channelMessage(channelId, replyId), {
            body: { content, allowed_mentions: noPings },
          }),
        );
        return true;
      } catch (error) {
        if (isGone(error)) {
          return false;
        }
        throw error;
      }
    },
    remove: async (channelId, replyId) => {
      try {
        await paced(() => rest.delete(Routes.channelMessage(channelId, replyId)));
      } catch (error) {
        if (!isGone(error)) {
          throw error;
        }
      }
    },
  };
}

// Reads and changes a channel's name. Discord allows 2 renames per channel every 10 minutes.
export interface ChannelNamer {
  readonly nameOf: (channelId: string) => Promise<string>;
  // The reason goes in the server's audit log.
  readonly rename: (channelId: string, name: string, reason: string) => Promise<void>;
}

// One of the bot's own messages: its text, and the links of its cards.
export interface RecentPost {
  readonly content: string;
  readonly embedUrls: readonly string[];
}

// Reads the bot's own messages among a channel's most recent 50.
export type RecentPostReader = (channelId: string) => Promise<readonly RecentPost[]>;

const currentUser = z.object({ id: z.string() });
const recentMessages = z.array(
  z.object({
    author: z.object({ id: z.string() }),
    content: z.string(),
    embeds: z.array(z.object({ url: z.string().optional() })),
  }),
);

export function createRecentPostReader(rest: Pick<REST, "get">): RecentPostReader {
  let botUserId: Promise<string> | undefined;
  return async (channelId) => {
    // Cached once it succeeds. A failed lookup is forgotten, so the next check tries again.
    botUserId ??= rest
      .get(Routes.user())
      .then((body) => currentUser.parse(body).id)
      .catch((error: unknown) => {
        botUserId = undefined;
        throw error;
      });
    const [me, messages] = await Promise.all([
      botUserId,
      rest.get(Routes.channelMessages(channelId), { query: new URLSearchParams({ limit: "50" }) }),
    ]);
    return recentMessages
      .parse(messages)
      .filter((message) => message.author.id === me)
      .map((message) => ({
        content: message.content,
        embedUrls: message.embeds.flatMap((embed) => (embed.url === undefined ? [] : [embed.url])),
      }));
  };
}

const namedChannel = z.object({ name: z.string() });

export function createChannelNamer(rest: Pick<REST, "get" | "patch">): ChannelNamer {
  return {
    nameOf: async (channelId) => namedChannel.parse(await rest.get(Routes.channel(channelId))).name,
    rename: async (channelId, name, reason) => {
      const body = { name } satisfies RESTPatchAPIChannelJSONBody;
      await rest.patch(Routes.channel(channelId), { body, reason });
    },
  };
}
