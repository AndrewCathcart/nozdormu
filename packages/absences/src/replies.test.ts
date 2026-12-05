import { describe, expect, it } from "vitest";
import { recordedReply } from "./replies.ts";

describe("recordedReply", () => {
  it("gives a single day as its date", () => {
    expect(recordedReply([{ first: "2027-01-20", last: "2027-01-20" }])).toBe(
      "Got it: away 20 Jan.",
    );
  });

  it("gives days in one month as a range ending in the month", () => {
    expect(recordedReply([{ first: "2027-01-04", last: "2027-01-06" }])).toBe(
      "Got it: away 4–6 Jan.",
    );
  });

  it("names both months for a range across the end of a month or year", () => {
    expect(
      recordedReply([
        { first: "2027-02-27", last: "2027-03-03" },
        { first: "2027-12-30", last: "2028-01-02" },
      ]),
    ).toBe("Got it: away 27 Feb–3 Mar and 30 Dec–2 Jan.");
  });

  it("lists several ranges with commas and a final 'and'", () => {
    expect(
      recordedReply([
        { first: "2027-03-02", last: "2027-03-04" },
        { first: "2027-03-08", last: "2027-03-19" },
        { first: "2027-03-27", last: "2027-03-27" },
      ]),
    ).toBe("Got it: away 2–4 Mar, 8–19 Mar and 27 Mar.");
  });
});
