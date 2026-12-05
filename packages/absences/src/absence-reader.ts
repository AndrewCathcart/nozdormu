import type Anthropic from "@anthropic-ai/sdk";
import type { Logger } from "@nozdormu/core";
import { z } from "zod";
import type { DayRange } from "./absence-sheet.ts";
import { type PostDays, systemPrompt, userPrompt } from "./prompt.ts";

export type UnclearProblem = "no_days" | "impossible_dates" | "backwards_range";

export type AbsenceReading =
  | { readonly kind: "absence"; readonly ranges: readonly DayRange[] }
  | { readonly kind: "not_absence" }
  | { readonly kind: "unclear"; readonly problem: UnclearProblem };

export type AbsenceReader = (post: string, days: PostDays) => Promise<AbsenceReading>;

export interface ClaudeAbsenceReaderDeps {
  readonly client: Pick<Anthropic, "messages">;
  readonly logger: Pick<Logger, "info">;
}

const day = { type: "string", format: "date" } as const;

const readingFormat = {
  type: "json_schema",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "ranges", "problem"],
    properties: {
      kind: { type: "string", enum: ["absence", "not_absence", "unclear"] },
      problem: {
        type: "string",
        enum: ["none", "no_days", "impossible_dates", "backwards_range"],
      },
      ranges: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["first", "last"],
          properties: { first: day, last: day },
        },
      },
    },
  },
} as const;

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string): boolean {
  if (!isoDatePattern.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const reading = z.object({
  kind: z.enum(["absence", "not_absence", "unclear"]),
  ranges: z.array(z.object({ first: z.string(), last: z.string() })),
  problem: z.enum(["none", "no_days", "impossible_dates", "backwards_range"]),
});

function dayAfter(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function joined(ranges: readonly DayRange[]): DayRange[] {
  const sorted = ranges.toSorted((a, b) => a.first.localeCompare(b.first));
  return sorted.reduce<DayRange[]>((merged, range) => {
    const previous = merged.at(-1);
    if (previous !== undefined && range.first <= dayAfter(previous.last)) {
      merged[merged.length - 1] = {
        first: previous.first,
        last: range.last > previous.last ? range.last : previous.last,
      };
      return merged;
    }
    merged.push({ first: range.first, last: range.last });
    return merged;
  }, []);
}

function parseReading(text: string): AbsenceReading {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("Haiku's reading of the post wasn't valid.");
  }
  const parsed = reading.safeParse(json);
  if (!parsed.success) {
    throw new Error("Haiku's reading of the post wasn't valid.");
  }
  const { kind, ranges, problem } = parsed.data;
  if (kind === "not_absence") {
    return { kind };
  }
  if (kind === "unclear") {
    return { kind, problem: problem === "none" ? "no_days" : problem };
  }
  if (problem !== "none") {
    return { kind: "unclear", problem };
  }
  if (ranges.length === 0) {
    return { kind: "unclear", problem: "no_days" };
  }
  if (!ranges.every((range) => isRealDate(range.first) && isRealDate(range.last))) {
    return { kind: "unclear", problem: "impossible_dates" };
  }
  if (ranges.some((range) => range.first > range.last)) {
    return { kind: "unclear", problem: "backwards_range" };
  }
  return { kind, ranges: joined(ranges) };
}

export function createClaudeAbsenceReader(deps: ClaudeAbsenceReaderDeps): AbsenceReader {
  return async (post, days) => {
    const message = await deps.client.messages.create(
      {
        model: "claude-haiku-5-5",
        max_tokens: 8000,
        output_config: { effort: "medium", format: readingFormat },
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt(post, days) }],
      },
      { timeout: 30_000, maxRetries: 1 },
    );
    deps.logger.info(
      {
        event: "absences.claude_replied",
        model: message.model,
        stopReason: message.stop_reason,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      },
      "Haiku read a post",
    );
    if (message.stop_reason === "refusal") {
      throw new Error("Haiku declined to read the post.");
    }
    if (message.stop_reason === "max_tokens") {
      throw new Error("Haiku's reading of the post was cut off at the token limit.");
    }
    const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : []));
    return parseReading(text.join(""));
  };
}
