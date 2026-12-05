import { describe, expect, it } from "vitest";
import { createAbsenceSheet } from "./absence-sheet.ts";
import { createFakeSheets, type FakeTab } from "./fake-sheets.ts";
import type { CellValue } from "./google-sheets.ts";

const spreadsheetId = "made-up-officer-sheet";
const officersHeading = ["Player", "First day away", "Last day away", "Note"];
const heading = [...officersHeading, "Last day (calc)", "Message ID"];
const dateFormat = { type: "DATE", pattern: "ddd d mmm yyyy" };

const christmasEve2026 = 46380;
const fourthJan2027 = 46391;
const sixthJan2027 = 46393;
const twentiethJan2027 = 46407;

function absencesTab(rows: readonly (readonly CellValue[])[], rowCount?: number): FakeTab {
  return {
    title: "Absences",
    sheetId: 41,
    rows,
    lastDayFormulaColumn: 4,
    ...(rowCount === undefined ? {} : { rowCount }),
  };
}

function setUp(rows: readonly (readonly CellValue[])[], rowCount?: number) {
  const fake = createFakeSheets(spreadsheetId, [
    { title: "Roster", sheetId: 40, rows: [["Player"]] },
    absencesTab(rows, rowCount),
  ]);
  return { fake, sheet: createAbsenceSheet({ api: fake.api, spreadsheetId }) };
}

describe("recordAbsences", () => {
  it("writes one row per range after the officers' rows: player, days away and the post's ID", async () => {
    const { fake, sheet } = setUp([
      officersHeading,
      ["Emberfall", christmasEve2026, "", "dentist"],
    ]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-06" },
      { first: "2027-01-20", last: "2027-01-20" },
    ]);

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
      ["Brightwhisker", fourthJan2027, sixthJan2027, "", sixthJan2027, "500000000000000001"],
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
  });

  it("writes days as dates in the sheet's date format", async () => {
    const { fake, sheet } = setUp([officersHeading]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-06" },
    ]);

    expect([fake.numberFormat("Absences", 1, 1), fake.numberFormat("Absences", 1, 2)]).toEqual([
      dateFormat,
      dateFormat,
    ]);
  });

  it("heads column F 'Message ID' and hides it the first time", async () => {
    const { fake, sheet } = setUp([officersHeading]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-04" },
    ]);

    expect(fake.values("Absences")[0]?.[5]).toBe("Message ID");
    expect(fake.hiddenColumns("Absences")).toEqual([4, 5]);
  });

  it("never writes to the hidden formula column, which goes on working out each row's last day", async () => {
    const { fake, sheet } = setUp([officersHeading]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-06" },
      { first: "2027-01-20", last: "2027-01-20" },
    ]);

    expect(fake.values("Absences").map((row) => row[4])).toEqual([
      "Last day (calc)",
      sixthJan2027,
      twentiethJan2027,
    ]);
  });

  it("rewrites an edited post's rows where they are and deletes the ones it no longer needs", async () => {
    const { fake, sheet } = setUp([
      heading,
      ["Brightwhisker", fourthJan2027, sixthJan2027, "", "", "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist"],
      ["Brightwhisker", twentiethJan2027, "", "", "", "500000000000000001"],
      ["Mossbeard", christmasEve2026],
    ]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-20", last: "2027-01-20" },
    ]);

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
      ["Mossbeard", christmasEve2026, "", "", christmasEve2026],
    ]);
  });

  it("adds rows after the last used row when an edited post has more ranges", async () => {
    const { fake, sheet } = setUp([
      heading,
      ["Brightwhisker", fourthJan2027, "", "", "", "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist"],
    ]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-06" },
      { first: "2027-01-20", last: "2027-01-20" },
    ]);

    expect(fake.values("Absences")).toEqual([
      heading,
      ["Brightwhisker", fourthJan2027, sixthJan2027, "", sixthJan2027, "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
      ["Brightwhisker", twentiethJan2027, "", "", twentiethJan2027, "500000000000000001"],
    ]);
  });

  it("keeps a note an officer added to one of the bot's rows when the post is edited", async () => {
    const { fake, sheet } = setUp([
      heading,
      ["Brightwhisker", fourthJan2027, "", "back late", "", "500000000000000001"],
    ]);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-06" },
    ]);

    expect(fake.values("Absences")[1]).toEqual([
      "Brightwhisker",
      fourthJan2027,
      sixthJan2027,
      "back late",
      sixthJan2027,
      "500000000000000001",
    ]);
  });

  it("adds rows to the sheet when it has no empty rows left", async () => {
    const { fake, sheet } = setUp([heading, ["Emberfall", christmasEve2026]], 2);

    await sheet.recordAbsences("500000000000000001", "Brightwhisker", [
      { first: "2027-01-04", last: "2027-01-04" },
    ]);

    expect(fake.rowCount("Absences")).toBe(3);
    expect(fake.values("Absences")[2]).toEqual([
      "Brightwhisker",
      fourthJan2027,
      "",
      "",
      fourthJan2027,
      "500000000000000001",
    ]);
  });

  it("refuses to write when column F has some other heading", async () => {
    const { fake, sheet } = setUp([[...officersHeading, "", "Comments"]]);

    await expect(
      sheet.recordAbsences("500000000000000001", "Brightwhisker", [
        { first: "2027-01-04", last: "2027-01-04" },
      ]),
    ).rejects.toThrow(
      new Error("Column F of the Absences tab has another heading, so the bot won't write there."),
    );
    expect(fake.batches).toEqual([]);
  });

  it("fails when the sheet has no Absences tab", async () => {
    const fake = createFakeSheets(spreadsheetId, [
      { title: "Roster", sheetId: 40, rows: [["Player"]] },
    ]);
    const sheet = createAbsenceSheet({ api: fake.api, spreadsheetId });

    await expect(
      sheet.recordAbsences("500000000000000001", "Brightwhisker", [
        { first: "2027-01-04", last: "2027-01-04" },
      ]),
    ).rejects.toThrow(new Error("The officer sheet has no Absences tab."));
  });

  it("makes one change at a time, so posts arriving together don't overwrite each other", async () => {
    const { fake, sheet } = setUp([officersHeading]);

    await Promise.all([
      sheet.recordAbsences("500000000000000001", "Brightwhisker", [
        { first: "2027-01-04", last: "2027-01-04" },
      ]),
      sheet.recordAbsences("500000000000000002", "Mossbeard", [
        { first: "2027-01-20", last: "2027-01-20" },
      ]),
    ]);

    expect(fake.values("Absences").map((row) => row[0])).toEqual([
      "Player",
      "Brightwhisker",
      "Mossbeard",
    ]);
  });
});

describe("removeAbsences", () => {
  it("deletes a post's rows and leaves the officers' rows", async () => {
    const { fake, sheet } = setUp([
      heading,
      ["Brightwhisker", fourthJan2027, "", "", "", "500000000000000001"],
      ["Emberfall", christmasEve2026, "", "dentist"],
      ["Brightwhisker", twentiethJan2027, "", "", "", "500000000000000001"],
    ]);

    const removed = await sheet.removeAbsences("500000000000000001");

    expect(removed).toBe(2);
    expect(fake.values("Absences")).toEqual([
      heading,
      ["Emberfall", christmasEve2026, "", "dentist", christmasEve2026],
    ]);
  });

  it("changes nothing for a post that has no rows", async () => {
    const { fake, sheet } = setUp([heading, ["Emberfall", christmasEve2026, "", "dentist"]]);

    const removed = await sheet.removeAbsences("500000000000000001");

    expect(removed).toBe(0);
    expect(fake.batches).toEqual([]);
  });
});
