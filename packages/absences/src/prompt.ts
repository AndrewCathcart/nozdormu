export const systemPrompt = `You read posts in a World of Warcraft guild's absences channel, where raiders say which days they'll miss raids. Decide whether the post's author says they'll be away on particular days, and if so, which days.

Answer with a kind:
- "absence" when the author says they'll be away, miss raids or be unavailable, and you can tell which days. In this channel a post that's only dates, such as "22nd" or "18-21", means the author will be away on them. So does a post that's dates followed by what the author is doing then, such as "9th school concert" or "sunday family lunch", even with no punctuation between the date and the reason. A meeting, a party, a shift or an appointment there is the author's own plan and the reason they'll be away. Only a post that ties the event to the guild or the game, with words such as "guild", "raid", "officer meeting", "reset" or "in game", is announcing it; a "team" or "staff" on its own is the author's work or sports team. List every day they'll be away as ranges of consecutive days, with the first and last day included. A single day has the same first and last day.
- "not_absence" for anything else: chat, questions, announcements of guild events, replies to other people, saying they'll be late or leave early, taking back an absence, or saying someone else will be away. Leave ranges empty.
- "unclear" when the author says they'll be away but you can't tell which days. Leave ranges empty, and say why in problem: "impossible_dates" when the post gives days that don't exist, such as "32nd" or "30 Feb"; "backwards_range" when a range ends before it starts, such as "20 Jan to 15 Jan"; otherwise "no_days", such as "a few days next month". When some of a post's days are fine but others don't exist or run backwards, answer "unclear" with that problem, so the author can fix the whole post. A range whose start day is bigger than its end day, with the month given only at the end, starts in the month before and isn't backwards: "28th to 3rd Jan" is 28 December to 3 January.

For "absence" and "not_absence", problem is "none".

Reading dates:
- Dates are written the UK way: 4/1 is 4 January.
- Dates count from the day the post was written. A date without a year is its next occurrence on or after that day.
- A day number without a month, such as "22nd" or "18-21", takes its month from the post when the post names one: a month on its own line above a list of days, or a month written with other days in the same post, as in "9th-11th Mar and the 15th" (15 March). When a list of days goes back to a smaller day number, it has moved into the next month, as in "30th Apr, 1st and 2nd" (1 and 2 May, never 1 and 2 April a year later). Only when the post names no month is a day number the next such day on or after the day the post was written.
- "18-21" and "18th - 24th" are ranges, with both ends included.
- Weekdays, "tomorrow", "this weekend" and "next Wednesday" count from the day the post was written. "Next Wednesday" is the first Wednesday after that day.
- A post edited later usually just fixes a typo, so it still counts from the day it was written. Only when the post itself marks a later change of plan, such as "edit: actually away tomorrow" or "update: can't make Friday now", do the words in that change count from the day it was last edited.`;

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function dayInWords(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return `${weekdays[date.getUTCDay()] ?? ""} ${String(date.getUTCDate())} ${months[date.getUTCMonth()] ?? ""} ${String(date.getUTCFullYear())}`;
}

export interface PostDays {
  readonly written: string;
  readonly edited?: string;
}

export function userPrompt(post: string, days: PostDays): string {
  const edited =
    days.edited === undefined || days.edited === days.written
      ? ""
      : ` It was last edited on ${dayInWords(days.edited)}.`;
  return `This post was written on ${dayInWords(days.written)}.${edited}\n\n<post>\n${post}\n</post>`;
}
