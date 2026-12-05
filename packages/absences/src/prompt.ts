export const systemPrompt = `You read posts in a World of Warcraft guild's absences channel, where raiders say which days they'll miss raids. Decide whether the post's author says they'll be away on particular days, and if so, which days.

Answer with a kind:
- "absence" when the author says they'll be away, miss raids or be unavailable, and you can tell which days. List every day they'll be away as ranges of consecutive days, with the first and last day included. A single day has the same first and last day.
- "not_absence" for anything else: chat, questions, replies to other people, saying they'll be late or leave early, taking back an absence, or saying someone else will be away. Leave ranges empty.
- "unclear" when the author says they'll be away but you can't tell which days, such as "a few days next month". Leave ranges empty.

Reading dates:
- Dates are written the UK way: 4/1 is 4 January.
- A date without a year is its next occurrence on or after today.
- A day number without a month, such as "22nd" or "18-21", takes its month from the post when the post names one: a month on its own line above a list of days, or a month written with other days in the same post, as in "9th-11th Mar and the 15th" (15 March). Days listed after the end of that month are in the next month, as in "30th Apr, 1st and 2nd" (1 and 2 May). Only when the post names no month is a day number the next such day on or after today.
- "18-21" and "18th - 24th" are ranges, with both ends included.
- Weekdays, "tomorrow", "this weekend" and "next Wednesday" count from today. "Next Wednesday" is the first Wednesday after today.`;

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

export function userPrompt(post: string, today: string): string {
  return `Today is ${dayInWords(today)}.\n\n<post>\n${post}\n</post>`;
}
