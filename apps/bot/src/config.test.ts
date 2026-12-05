import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";

const validEnv = {
  DISCORD_TOKEN: "made-up-token",
  DISCORD_APPLICATION_ID: "100000000000000001",
  DISCORD_GUILD_ID: "200000000000000002",
  DATABASE_URL: "postgres://made-up-user:made-up-password@localhost:5432/nozdormu",
  YOUTUBE_ALERT_CHANNEL_ID: "300000000000000003",
  ANTHROPIC_API_KEY: "made-up-key",
  OPENAI_API_KEY: "made-up-openai-key",
  DIGEST_CHANNEL_IDS: "300000000000000004,300000000000000005",
  DIGEST_POST_CHANNEL_ID: "300000000000000006",
  FOREVER_NEWS_CHANNEL_ID: "300000000000000007",
  GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({
    type: "service_account",
    client_email: "made-up-bot@made-up-project.iam.gserviceaccount.com",
    private_key: "-----BEGIN PRIVATE KEY-----\nmade-up\n-----END PRIVATE KEY-----\n",
  }),
  OFFICER_SHEET_ID: "1MadeUpSpreadsheetId_ab-cdEFGHijklmnopqrstu",
  ABSENCES_CHANNEL_ID: "300000000000000008",
};

describe("loadConfig", () => {
  it("reads the Discord settings from the environment", () => {
    expect(loadConfig(validEnv)).toEqual({
      ok: true,
      config: {
        discord: {
          token: "made-up-token",
          applicationId: "100000000000000001",
          guildId: "200000000000000002",
        },
        database: { url: "postgres://made-up-user:made-up-password@localhost:5432/nozdormu" },
        youtube: { alertChannelId: "300000000000000003" },
        anthropic: { apiKey: "made-up-key" },
        openai: { apiKey: "made-up-openai-key" },
        digest: {
          channelIds: ["300000000000000004", "300000000000000005"],
          postChannelId: "300000000000000006",
        },
        foreverNews: { channelId: "300000000000000007" },
        absences: {
          channelId: "300000000000000008",
          officerSheetId: "1MadeUpSpreadsheetId_ab-cdEFGHijklmnopqrstu",
          serviceAccountKey: {
            clientEmail: "made-up-bot@made-up-project.iam.gserviceaccount.com",
            privateKey: "-----BEGIN PRIVATE KEY-----\nmade-up\n-----END PRIVATE KEY-----\n",
          },
        },
      },
    });
  });

  it("names each missing setting, treating an empty value as missing", () => {
    expect(loadConfig({ DISCORD_TOKEN: "", DISCORD_APPLICATION_ID: "100000000000000001" })).toEqual(
      {
        ok: false,
        problems: [
          "DISCORD_TOKEN is missing.",
          "DISCORD_GUILD_ID is missing.",
          "DATABASE_URL is missing.",
          "YOUTUBE_ALERT_CHANNEL_ID is missing.",
          "ANTHROPIC_API_KEY is missing.",
          "OPENAI_API_KEY is missing.",
          "DIGEST_CHANNEL_IDS is missing.",
          "DIGEST_POST_CHANNEL_ID is missing.",
          "FOREVER_NEWS_CHANNEL_ID is missing.",
          "GOOGLE_SERVICE_ACCOUNT_KEY is missing.",
          "OFFICER_SHEET_ID is missing.",
          "ABSENCES_CHANNEL_ID is missing.",
        ],
      },
    );
  });

  it("names each setting that isn't a Discord ID", () => {
    expect(
      loadConfig({ ...validEnv, DISCORD_APPLICATION_ID: "not-an-id", DISCORD_GUILD_ID: "123" }),
    ).toEqual({
      ok: false,
      problems: [
        "DISCORD_APPLICATION_ID must be a Discord ID (17 to 20 digits).",
        "DISCORD_GUILD_ID must be a Discord ID (17 to 20 digits).",
      ],
    });
  });

  it("reads a list of channel IDs separated by commas and spaces", () => {
    const loaded = loadConfig({
      ...validEnv,
      DIGEST_CHANNEL_IDS: " 300000000000000004, 300000000000000005 ",
    });

    expect(loaded.ok && loaded.config.digest.channelIds).toEqual([
      "300000000000000004",
      "300000000000000005",
    ]);
  });

  it("names a channel list with something in it that isn't a Discord ID, without repeating it", () => {
    expect(loadConfig({ ...validEnv, DIGEST_CHANNEL_IDS: "300000000000000004,general" })).toEqual({
      ok: false,
      problems: ["DIGEST_CHANNEL_IDS must be Discord IDs (17 to 20 digits) separated by commas."],
    });
  });

  it("reports an empty ID once, as missing", () => {
    expect(loadConfig({ ...validEnv, DISCORD_GUILD_ID: "" })).toEqual({
      ok: false,
      problems: ["DISCORD_GUILD_ID is missing."],
    });
  });

  it("names a database URL that isn't a Postgres URL, without repeating it", () => {
    expect(
      loadConfig({
        ...validEnv,
        DATABASE_URL: "mysql://made-up-user:made-up-password@localhost/db",
      }),
    ).toEqual({
      ok: false,
      problems: ["DATABASE_URL must be a postgres:// URL."],
    });
  });

  it("names a database URL that can't be parsed, without repeating it", () => {
    expect(
      loadConfig({
        ...validEnv,
        DATABASE_URL: "postgres://made-up-user:made-up-password@bad host/nozdormu",
      }),
    ).toEqual({ ok: false, problems: ["DATABASE_URL must be a postgres:// URL."] });
  });

  it("names a service account key that isn't JSON, without repeating it", () => {
    expect(loadConfig({ ...validEnv, GOOGLE_SERVICE_ACCOUNT_KEY: "made-up-not-json" })).toEqual({
      ok: false,
      problems: ["GOOGLE_SERVICE_ACCOUNT_KEY must be the service account's JSON key."],
    });
  });

  it("names a service account key without its email and private key", () => {
    expect(
      loadConfig({
        ...validEnv,
        GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ type: "service_account" }),
      }),
    ).toEqual({
      ok: false,
      problems: ["GOOGLE_SERVICE_ACCOUNT_KEY must be the service account's JSON key."],
    });
  });

  it("names an officer sheet ID that isn't a spreadsheet ID, such as a whole link", () => {
    expect(
      loadConfig({
        ...validEnv,
        OFFICER_SHEET_ID:
          "https://docs.google.com/spreadsheets/d/1MadeUpSpreadsheetId_ab-cdEFGHijklmnopqrstu/edit",
      }),
    ).toEqual({
      ok: false,
      problems: ["OFFICER_SHEET_ID must be the ID from the sheet's link, between /d/ and /edit."],
    });
  });

  it("names an absences channel that isn't a Discord ID", () => {
    expect(loadConfig({ ...validEnv, ABSENCES_CHANNEL_ID: "absences" })).toEqual({
      ok: false,
      problems: ["ABSENCES_CHANNEL_ID must be a Discord ID (17 to 20 digits)."],
    });
  });
});
