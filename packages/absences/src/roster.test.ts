import { describe, expect, it } from "vitest";
import { createAbsenceSheet, type PostAuthor } from "./absence-sheet.ts";
import { createFakeSheets } from "./fake-sheets.ts";
import type { CellValue } from "./google-sheets.ts";

const spreadsheetId = "made-up-officer-sheet";
const rosterHeading = ["Player", "Main", "Class", "Role", "Officer notes"];

function setUp(rows: readonly (readonly CellValue[])[]) {
  const fake = createFakeSheets(spreadsheetId, [
    { title: "Roster", sheetId: 40, rows },
    { title: "Absences", sheetId: 41, rows: [["Player"]], lastDayFormulaColumn: 4 },
  ]);
  return { fake, sheet: createAbsenceSheet({ api: fake.api, spreadsheetId }) };
}

const author: PostAuthor = {
  id: "600000000000000001",
  nickname: null,
  globalName: null,
  username: "made_up_user",
};

describe("findPlayer", () => {
  it("finds the player whose row has the author's Discord ID", async () => {
    const { sheet } = setUp([
      [...rosterHeading, "Discord ID"],
      ["Emberfall", "Emberfall", "Mage", "Ranged", "", "600000000000000009"],
      ["Brightwhisker", "Brightwhisker", "Priest", "Healer", "", "600000000000000001"],
    ]);

    expect(await sheet.findPlayer(author)).toBe("Brightwhisker");
  });

  it("matches the server nickname to a player's name, ignoring case, and keeps the author's ID in a new Discord ID column", async () => {
    const { fake, sheet } = setUp([
      rosterHeading,
      ["Emberfall", "Emberfall", "Mage", "Ranged"],
      ["Brightwhisker", "Brightwhisker", "Priest", "Healer", "likes Wednesdays"],
    ]);

    const player = await sheet.findPlayer({ ...author, nickname: "BRIGHTWHISKER" });

    expect(player).toBe("Brightwhisker");
    expect(fake.values("Roster")).toEqual([
      [...rosterHeading, "Discord ID"],
      ["Emberfall", "Emberfall", "Mage", "Ranged"],
      [
        "Brightwhisker",
        "Brightwhisker",
        "Priest",
        "Healer",
        "likes Wednesdays",
        "600000000000000001",
      ],
    ]);
  });

  it("formats a new Discord ID column as text, so an ID an officer types keeps every digit", async () => {
    const { fake, sheet } = setUp([rosterHeading, ["Brightwhisker"]]);

    await sheet.findPlayer({ ...author, nickname: "Brightwhisker" });

    expect([fake.numberFormat("Roster", 1, 5), fake.numberFormat("Roster", 999, 5)]).toEqual([
      { type: "TEXT" },
      { type: "TEXT" },
    ]);
  });

  it("puts the author's ID in the existing Discord ID column", async () => {
    const { fake, sheet } = setUp([
      ["Player", "Discord ID", "Main"],
      ["Brightwhisker", "", "Brightwhisker"],
    ]);

    await sheet.findPlayer({ ...author, nickname: "Brightwhisker" });

    expect(fake.values("Roster")).toEqual([
      ["Player", "Discord ID", "Main"],
      ["Brightwhisker", "600000000000000001", "Brightwhisker"],
    ]);
  });

  it("tries the display name when the nickname matches nobody", async () => {
    const { sheet } = setUp([rosterHeading, ["Brightwhisker"]]);

    const player = await sheet.findPlayer({
      ...author,
      nickname: "Bright (healer)",
      globalName: "brightwhisker",
    });

    expect(player).toBe("Brightwhisker");
  });

  it("tries the username last", async () => {
    const { sheet } = setUp([rosterHeading, ["Made_Up_User"]]);

    const player = await sheet.findPlayer({ ...author, nickname: "Bright", globalName: "Whisker" });

    expect(player).toBe("Made_Up_User");
  });

  it("prefers the nickname's player when the names match different rows", async () => {
    const { sheet } = setUp([rosterHeading, ["Made_Up_User"], ["Brightwhisker"]]);

    const player = await sheet.findPlayer({ ...author, nickname: "Brightwhisker" });

    expect(player).toBe("Brightwhisker");
  });

  it("ignores spaces around a player's name, giving the name exactly as the roster has it", async () => {
    const { sheet } = setUp([rosterHeading, [" Brightwhisker "]]);

    const player = await sheet.findPlayer({ ...author, nickname: "Brightwhisker" });

    expect(player).toBe(" Brightwhisker ");
  });

  it("doesn't match a name on a row that already has someone else's Discord ID", async () => {
    const { sheet } = setUp([
      ["Player", "Discord ID"],
      ["Brightwhisker", "600000000000000009"],
    ]);

    expect(await sheet.findPlayer({ ...author, nickname: "Brightwhisker" })).toBeUndefined();
  });

  it("finds nobody, and writes nothing, when no name matches", async () => {
    const { fake, sheet } = setUp([rosterHeading, ["Emberfall"]]);

    const player = await sheet.findPlayer({ ...author, nickname: "Brightwhisker" });

    expect(player).toBeUndefined();
    expect(fake.batches).toEqual([]);
  });

  it("fails when the sheet has no Roster tab", async () => {
    const fake = createFakeSheets(spreadsheetId, [
      { title: "Absences", sheetId: 41, rows: [["Player"]] },
    ]);
    const sheet = createAbsenceSheet({ api: fake.api, spreadsheetId });

    await expect(sheet.findPlayer(author)).rejects.toThrow(
      new Error("The officer sheet has no Roster tab."),
    );
  });
});
