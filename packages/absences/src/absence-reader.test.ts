import Anthropic from "@anthropic-ai/sdk";
import type { Logger } from "@nozdormu/core";
import { describe, expect, it, vi } from "vitest";
import { createClaudeAbsenceReader } from "./absence-reader.ts";

interface Reply {
  readonly text: string;
  readonly stopReason?: "end_turn" | "max_tokens" | "refusal";
}

function replied(reply: Reply): Response {
  return new Response(
    JSON.stringify({
      id: "msg_made_up",
      type: "message",
      role: "assistant",
      model: "claude-haiku-5-5",
      content: [
        { type: "thinking", thinking: "", signature: "made-up-signature" },
        { type: "text", text: reply.text },
      ],
      stop_reason: reply.stopReason ?? "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 612, output_tokens: 148 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function createReader(reply: Reply) {
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(replied(reply)));
  const logger = { info: vi.fn<Logger["info"]>() } satisfies Pick<Logger, "info">;
  const client = new Anthropic({ apiKey: "made-up-key", fetch, maxRetries: 0 });
  return { fetch, logger, read: createClaudeAbsenceReader({ client, logger }) };
}

function requestBody(fetch: ReturnType<typeof createReader>["fetch"]): unknown {
  const [, init] = fetch.mock.calls[0] ?? [];
  return typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
}

const absence = (ranges: readonly { first: string; last: string }[]) =>
  JSON.stringify({ kind: "absence", ranges });

const listOfDays = "January\n4th, 5th, 6th\n9th - 14th\n20th";

describe("createClaudeAbsenceReader", () => {
  it("asks Haiku for a structured reading of the post, giving today's date and weekday", async () => {
    const { fetch, read } = createReader({
      text: absence([{ first: "2027-01-04", last: "2027-01-04" }]),
    });

    await read(listOfDays, "2026-12-05");

    expect(requestBody(fetch)).toMatchObject({
      model: "claude-haiku-5-5",
      output_config: {
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "ranges"],
            properties: {
              kind: { type: "string", enum: ["absence", "not_absence", "unclear"] },
              ranges: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["first", "last"],
                  properties: {
                    first: { type: "string", format: "date" },
                    last: { type: "string", format: "date" },
                  },
                },
              },
            },
          },
        },
      },
      messages: [
        {
          role: "user",
          content:
            "Today is Saturday 5 December 2026.\n\n<post>\nJanuary\n4th, 5th, 6th\n9th - 14th\n20th\n</post>",
        },
      ],
    });
  });

  it("reads an absence as the days Haiku found", async () => {
    const { read } = createReader({
      text: absence([
        { first: "2027-01-09", last: "2027-01-14" },
        { first: "2027-01-20", last: "2027-01-20" },
      ]),
    });

    expect(await read(listOfDays, "2026-12-05")).toEqual({
      kind: "absence",
      ranges: [
        { first: "2027-01-09", last: "2027-01-14" },
        { first: "2027-01-20", last: "2027-01-20" },
      ],
    });
  });

  it("joins days next to each other into one range", async () => {
    const { read } = createReader({
      text: absence([
        { first: "2027-01-04", last: "2027-01-04" },
        { first: "2027-01-05", last: "2027-01-05" },
        { first: "2027-01-06", last: "2027-01-06" },
        { first: "2027-01-20", last: "2027-01-20" },
      ]),
    });

    expect(await read(listOfDays, "2026-12-05")).toEqual({
      kind: "absence",
      ranges: [
        { first: "2027-01-04", last: "2027-01-06" },
        { first: "2027-01-20", last: "2027-01-20" },
      ],
    });
  });

  it("puts ranges in order and joins ones that overlap, across the end of a month", async () => {
    const { read } = createReader({
      text: absence([
        { first: "2027-03-01", last: "2027-03-03" },
        { first: "2027-02-27", last: "2027-02-28" },
        { first: "2027-01-20", last: "2027-01-20" },
      ]),
    });

    expect(await read("made-up post", "2026-12-05")).toEqual({
      kind: "absence",
      ranges: [
        { first: "2027-01-20", last: "2027-01-20" },
        { first: "2027-02-27", last: "2027-03-03" },
      ],
    });
  });

  it("reads chat as not an absence", async () => {
    const { read } = createReader({ text: JSON.stringify({ kind: "not_absence", ranges: [] }) });

    expect(await read("anyone got a spare flask?", "2026-12-05")).toEqual({ kind: "not_absence" });
  });

  it("reads a post with dates Haiku couldn't pin down as unclear", async () => {
    const { read } = createReader({ text: JSON.stringify({ kind: "unclear", ranges: [] }) });

    expect(await read("might be away a few days next month", "2026-12-05")).toEqual({
      kind: "unclear",
    });
  });

  it("treats an absence without any days as unclear", async () => {
    const { read } = createReader({ text: absence([]) });

    expect(await read("away for a bit", "2026-12-05")).toEqual({ kind: "unclear" });
  });

  it("fails, without quoting the reply, when it isn't the reading asked for", async () => {
    const { read } = createReader({ text: "Brightwhisker is away on the 4th" });

    await expect(read(listOfDays, "2026-12-05")).rejects.toThrow(
      new Error("Haiku's reading of the post wasn't valid."),
    );
  });

  it("fails when a day Haiku gives isn't a real date", async () => {
    const { read } = createReader({ text: absence([{ first: "2027-02-29", last: "2027-02-29" }]) });

    await expect(read(listOfDays, "2026-12-05")).rejects.toThrow(
      new Error("Haiku's reading of the post wasn't valid."),
    );
  });

  it("fails when a range Haiku gives ends before it starts", async () => {
    const { read } = createReader({ text: absence([{ first: "2027-01-06", last: "2027-01-04" }]) });

    await expect(read(listOfDays, "2026-12-05")).rejects.toThrow(
      new Error("Haiku's reading of the post wasn't valid."),
    );
  });

  it("fails when Haiku declines to read the post", async () => {
    const { read } = createReader({ text: "", stopReason: "refusal" });

    await expect(read(listOfDays, "2026-12-05")).rejects.toThrow(
      new Error("Haiku declined to read the post."),
    );
  });

  it("logs the model and tokens used, and nothing from the post", async () => {
    const { logger, read } = createReader({
      text: JSON.stringify({ kind: "not_absence", ranges: [] }),
    });

    await read("anyone got a spare flask?", "2026-12-05");

    expect(logger.info).toHaveBeenCalledWith(
      {
        event: "absences.claude_replied",
        model: "claude-haiku-5-5",
        stopReason: "end_turn",
        inputTokens: 612,
        outputTokens: 148,
      },
      "Haiku read a post",
    );
  });
});
