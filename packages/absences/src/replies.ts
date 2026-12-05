import type { DayRange } from "./absence-sheet.ts";

const monthAbbreviations = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function dayAndMonth(isoDate: string): { readonly day: string; readonly month: string } {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return {
    day: String(date.getUTCDate()),
    month: monthAbbreviations[date.getUTCMonth()] ?? "",
  };
}

function describeRange(range: DayRange): string {
  const first = dayAndMonth(range.first);
  const last = dayAndMonth(range.last);
  if (range.first === range.last) {
    return `${first.day} ${first.month}`;
  }
  if (range.first.slice(0, 7) === range.last.slice(0, 7)) {
    return `${first.day}–${last.day} ${last.month}`;
  }
  return `${first.day} ${first.month}–${last.day} ${last.month}`;
}

function listInWords(items: readonly string[]): string {
  const last = items.at(-1) ?? "";
  return items.length <= 1 ? last : `${items.slice(0, -1).join(", ")} and ${last}`;
}

export function recordedReply(ranges: readonly DayRange[]): string {
  return `Got it: away ${listInWords(ranges.map(describeRange))}.`;
}

export const unclearReply =
  "I couldn't tell which days you'll be away, so I haven't recorded anything. Could you edit your post to give the dates, like \"away 4–6 Jan\"?";

export const notOnRosterReply =
  "I couldn't find you on the roster, so I haven't recorded this. An officer needs to add you; then edit this post and I'll record it.";

export const removedReply = "Got it: this post no longer says you'll be away, so I've removed it.";

export const failedReply =
  "Sorry, I couldn't record this yet. I'll keep trying for a few minutes; if this message doesn't change to \"Got it\", please tell an officer.";
