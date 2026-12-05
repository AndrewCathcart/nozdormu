import { ChannelType, Routes } from "discord-api-types/v10";
import { DiscordAPIError, type REST } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createChannelNamer,
  createChannelPublisher,
  createChannelReplier,
  createMemberNicknameReader,
  createRecentChannelPostReader,
  createRecentPostReader,
} from "./discord.ts";

const botUserId = "900000000000000009";
const channelId = "300000000000000003";

function createFakeRest(messages: unknown) {
  return {
    get: vi.fn<REST["get"]>((route) =>
      Promise.resolve(route === Routes.user() ? { id: botUserId } : messages),
    ),
  } satisfies Pick<REST, "get">;
}

describe("createRecentPostReader", () => {
  it("returns the bot's own messages among the channel's recent ones", async () => {
    const rest = createFakeRest([
      { author: { id: botUserId }, content: "ScotteJaye just posted a new video!", embeds: [] },
      { author: { id: "800000000000000008" }, content: "Made-up chat message", embeds: [] },
    ]);

    expect(await createRecentPostReader(rest)(channelId)).toEqual([
      { content: "ScotteJaye just posted a new video!", embedUrls: [] },
    ]);
  });

  it("returns the links of the bot's cards", async () => {
    const rest = createFakeRest([
      {
        author: { id: botUserId },
        content: "",
        embeds: [
          { title: "Made-up News", url: "https://example.com/news/1" },
          { title: "No link" },
        ],
      },
    ]);

    expect(await createRecentPostReader(rest)(channelId)).toEqual([
      { content: "", embedUrls: ["https://example.com/news/1"] },
    ]);
  });

  it("asks Discord for the channel's last 50 messages", async () => {
    const rest = createFakeRest([]);

    await createRecentPostReader(rest)(channelId);

    expect(rest.get).toHaveBeenCalledWith(Routes.channelMessages(channelId), {
      query: new URLSearchParams({ limit: "50" }),
    });
  });

  it("looks up its own user again after a failed lookup", async () => {
    const rest = createFakeRest([
      { author: { id: botUserId }, content: "Posted earlier", embeds: [] },
    ]);
    rest.get.mockRejectedValueOnce(new Error("Discord is down"));
    const readRecentPosts = createRecentPostReader(rest);
    await expect(readRecentPosts(channelId)).rejects.toThrow("Discord is down");

    expect(await readRecentPosts(channelId)).toEqual([
      { content: "Posted earlier", embedUrls: [] },
    ]);
  });
});

function createFakePostingRest() {
  return { post: vi.fn<REST["post"]>().mockResolvedValue({}) } satisfies Pick<REST, "post">;
}

describe("createChannelPublisher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("posts the message in the channel", async () => {
    const rest = createFakePostingRest();

    await createChannelPublisher(rest)(channelId, { content: "Made-up news" });

    expect(rest.post).toHaveBeenCalledExactlyOnceWith(Routes.channelMessages(channelId), {
      body: { content: "Made-up news" },
    });
  });

  it("waits a second and a half after a post before the next, to stay clear of rate limits", async () => {
    const rest = createFakePostingRest();
    const publish = createChannelPublisher(rest);

    await publish(channelId, { content: "First" });
    const second = publish(channelId, { content: "Second" });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(rest.post).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(rest.post).toHaveBeenCalledTimes(2);
  });

  it("still posts the next message after one fails", async () => {
    const rest = createFakePostingRest();
    rest.post.mockRejectedValueOnce(new Error("Discord is down"));
    const publish = createChannelPublisher(rest);

    await expect(publish(channelId, { content: "First" })).rejects.toThrow("Discord is down");
    const second = publish(channelId, { content: "Second" });
    await vi.advanceTimersByTimeAsync(1_500);
    await second;

    expect(rest.post).toHaveBeenLastCalledWith(Routes.channelMessages(channelId), {
      body: { content: "Second" },
    });
  });

  it("posts the message in the channel, uploading any files with it", async () => {
    const rest = { post: vi.fn<REST["post"]>().mockResolvedValue({}) } satisfies Pick<REST, "post">;

    await createChannelPublisher(rest)(channelId, { content: "Made-up masthead" }, [
      { name: "this-week.jpg", data: new Uint8Array([1, 2, 3]) },
    ]);

    expect(rest.post).toHaveBeenCalledExactlyOnceWith(Routes.channelMessages(channelId), {
      body: { content: "Made-up masthead" },
      files: [{ name: "this-week.jpg", data: new Uint8Array([1, 2, 3]) }],
    });
  });
});

describe("createChannelNamer", () => {
  it("reads the channel's name from Discord", async () => {
    const rest = {
      get: vi
        .fn<REST["get"]>()
        .mockResolvedValue({ id: channelId, type: ChannelType.GuildText, name: "made-up-news" }),
      patch: vi.fn<REST["patch"]>().mockResolvedValue({}),
    } satisfies Pick<REST, "get" | "patch">;

    expect(await createChannelNamer(rest).nameOf(channelId)).toBe("made-up-news");
    expect(rest.get).toHaveBeenCalledWith(Routes.channel(channelId));
  });

  it("renames the channel, with a reason for the audit log", async () => {
    const rest = {
      get: vi.fn<REST["get"]>(),
      patch: vi.fn<REST["patch"]>().mockResolvedValue({}),
    } satisfies Pick<REST, "get" | "patch">;

    await createChannelNamer(rest).rename(channelId, "⏳made-up-in-10m", "Made-up reason");

    expect(rest.patch).toHaveBeenCalledWith(Routes.channel(channelId), {
      body: { name: "⏳made-up-in-10m" },
      reason: "Made-up reason",
    });
  });
});

function unknownMessage(method: string, url: string): DiscordAPIError {
  return new DiscordAPIError({ code: 10008, message: "Unknown Message" }, 10008, 404, method, url, {
    body: undefined,
  });
}

describe("createChannelReplier", () => {
  const postId = "500000000000000001";
  const replyId = "500000000000000009";

  function createFakeReplyRest() {
    return {
      post: vi.fn<REST["post"]>().mockResolvedValue({ id: replyId }),
      patch: vi.fn<REST["patch"]>().mockResolvedValue({ id: replyId }),
      delete: vi.fn<REST["delete"]>().mockResolvedValue(undefined),
    } satisfies Pick<REST, "post" | "patch" | "delete">;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replies to a post without pinging anyone, so Discord drops a repeat of the nonce, and gives back the reply's ID", async () => {
    const rest = createFakeReplyRest();

    const id = await createChannelReplier(rest).reply(
      channelId,
      postId,
      "Got it.",
      "made-up-nonce",
    );

    expect(id).toBe(replyId);
    expect(rest.post).toHaveBeenCalledExactlyOnceWith(Routes.channelMessages(channelId), {
      body: {
        content: "Got it.",
        message_reference: { message_id: postId, fail_if_not_exists: true },
        allowed_mentions: { parse: [], replied_user: false },
        nonce: "made-up-nonce",
        enforce_nonce: true,
      },
    });
  });

  it("gives back no reply when the post it would reply to has been deleted", async () => {
    const rest = createFakeReplyRest();
    rest.post.mockRejectedValueOnce(
      new DiscordAPIError(
        {
          code: 50035,
          message: "Invalid Form Body",
          errors: {
            message_reference: {
              _errors: [{ code: "MESSAGE_REFERENCE_UNKNOWN_MESSAGE", message: "Unknown message" }],
            },
          },
        },
        50035,
        400,
        "POST",
        Routes.channelMessages(channelId),
        { body: undefined },
      ),
    );

    expect(
      await createChannelReplier(rest).reply(channelId, postId, "Got it.", "made-up-nonce"),
    ).toBeUndefined();
  });

  it("still fails on other problems with a reply", async () => {
    const rest = createFakeReplyRest();
    const tooLong = new DiscordAPIError(
      {
        code: 50035,
        message: "Invalid Form Body",
        errors: { content: { _errors: [{ code: "BASE_TYPE_MAX_LENGTH", message: "Too long" }] } },
      },
      50035,
      400,
      "POST",
      Routes.channelMessages(channelId),
      { body: undefined },
    );
    rest.post.mockRejectedValueOnce(tooLong);

    await expect(
      createChannelReplier(rest).reply(channelId, postId, "Got it.", "made-up-nonce"),
    ).rejects.toBe(tooLong);
  });

  it("edits a reply, still pinging nobody", async () => {
    const rest = createFakeReplyRest();

    const edited = await createChannelReplier(rest).edit(channelId, replyId, "Got it, again.");

    expect(edited).toBe(true);
    expect(rest.patch).toHaveBeenCalledExactlyOnceWith(Routes.channelMessage(channelId, replyId), {
      body: { content: "Got it, again.", allowed_mentions: { parse: [], replied_user: false } },
    });
  });

  it("says so when the reply to edit has been deleted", async () => {
    const rest = createFakeReplyRest();
    rest.patch.mockRejectedValueOnce(
      unknownMessage("PATCH", Routes.channelMessage(channelId, replyId)),
    );

    expect(await createChannelReplier(rest).edit(channelId, replyId, "Got it, again.")).toBe(false);
  });

  it("deletes a reply, and doesn't mind when it's already gone", async () => {
    const rest = createFakeReplyRest();
    rest.delete.mockRejectedValueOnce(
      unknownMessage("DELETE", Routes.channelMessage(channelId, replyId)),
    );

    await createChannelReplier(rest).remove(channelId, replyId);

    expect(rest.delete).toHaveBeenCalledExactlyOnceWith(Routes.channelMessage(channelId, replyId));
  });

  it("waits a second and a half after each change before the next, to stay clear of rate limits", async () => {
    const rest = createFakeReplyRest();
    const replier = createChannelReplier(rest);

    await replier.reply(channelId, postId, "First", "made-up-nonce");
    const edit = replier.edit(channelId, replyId, "Second");
    await vi.advanceTimersByTimeAsync(1_499);
    expect(rest.patch).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await edit;
    expect(rest.patch).toHaveBeenCalledTimes(1);
  });
});

function apiPost(overrides: Record<string, unknown> = {}) {
  return {
    id: "500000000000000001",
    channel_id: channelId,
    content: "away 4-6 Jan",
    timestamp: "2026-12-05T12:00:00.000000+00:00",
    edited_timestamp: null,
    type: 0,
    author: { id: "600000000000000001", username: "made_up_user", global_name: "Bright" },
    ...overrides,
  };
}

function createFakeReadingRest(posts: readonly unknown[]) {
  return {
    get: vi.fn<REST["get"]>(() => Promise.resolve(posts)),
  } satisfies Pick<REST, "get">;
}

describe("createRecentChannelPostReader", () => {
  it("reads the channel's last 100 posts, oldest first, without looking anyone up", async () => {
    const rest = createFakeReadingRest([
      apiPost({
        id: "500000000000000002",
        content: "away 20 Jan",
        timestamp: "2026-12-05T12:05:00.000000+00:00",
        edited_timestamp: "2026-12-05T12:06:00.000000+00:00",
      }),
      apiPost(),
    ]);

    const posts = await createRecentChannelPostReader(rest)(channelId);

    expect(posts).toEqual([
      {
        id: "500000000000000001",
        channelId,
        content: "away 4-6 Jan",
        createdAt: new Date("2026-12-05T12:00:00Z"),
        editedAt: null,
        author: {
          id: "600000000000000001",
          username: "made_up_user",
          globalName: "Bright",
          bot: false,
        },
        nickname: null,
        fromWebhook: false,
        system: false,
      },
      {
        id: "500000000000000002",
        channelId,
        content: "away 20 Jan",
        createdAt: new Date("2026-12-05T12:05:00Z"),
        editedAt: new Date("2026-12-05T12:06:00Z"),
        author: {
          id: "600000000000000001",
          username: "made_up_user",
          globalName: "Bright",
          bot: false,
        },
        nickname: null,
        fromWebhook: false,
        system: false,
      },
    ]);
    expect(rest.get.mock.calls).toEqual([
      [Routes.channelMessages(channelId), { query: new URLSearchParams({ limit: "100" }) }],
    ]);
  });

  it("marks posts by bots, webhooks and Discord itself", async () => {
    const rest = createFakeReadingRest([
      apiPost({ id: "500000000000000003", type: 6 }),
      apiPost({ id: "500000000000000004", webhook_id: "800000000000000001" }),
      apiPost({
        id: "500000000000000005",
        author: { id: "700000000000000001", username: "made_up_bot", global_name: null, bot: true },
      }),
    ]);

    const posts = await createRecentChannelPostReader(rest)(channelId);

    expect(
      posts.map(({ id, system, fromWebhook, author }) => [id, system, fromWebhook, author.bot]),
    ).toEqual([
      ["500000000000000003", true, false, false],
      ["500000000000000004", false, true, false],
      ["500000000000000005", false, false, true],
    ]);
  });
});

function createFakeMemberRest(reply: () => Promise<unknown>) {
  return { get: vi.fn<REST["get"]>(reply) } satisfies Pick<REST, "get">;
}

describe("createMemberNicknameReader", () => {
  const guildId = "200000000000000002";

  it("gives a member's server nickname", async () => {
    const rest = createFakeMemberRest(() => Promise.resolve({ nick: "Brightwhisker" }));

    const nickname = await createMemberNicknameReader(rest, guildId)("600000000000000001");

    expect(nickname).toBe("Brightwhisker");
    expect(rest.get).toHaveBeenCalledExactlyOnceWith(
      Routes.guildMember(guildId, "600000000000000001"),
    );
  });

  it("gives no nickname for a member who hasn't set one", async () => {
    const rest = createFakeMemberRest(() => Promise.resolve({ nick: null }));

    expect(await createMemberNicknameReader(rest, guildId)("600000000000000001")).toBeNull();
  });

  it("gives no nickname for someone who has left the server", async () => {
    const rest = createFakeMemberRest(() =>
      Promise.reject(
        new DiscordAPIError(
          { code: 10007, message: "Unknown Member" },
          10007,
          404,
          "GET",
          Routes.guildMember(guildId, "600000000000000001"),
          { body: undefined },
        ),
      ),
    );

    expect(await createMemberNicknameReader(rest, guildId)("600000000000000001")).toBeNull();
  });
});
