import type { CellData, CellValue, SheetsApi, SheetsRequest } from "./google-sheets.ts";

export interface DayRange {
  readonly first: string;
  readonly last: string;
}

export interface PostAuthor {
  readonly id: string;
  readonly nickname: string | null;
  readonly globalName: string | null;
  readonly username: string;
}

export interface AbsenceSheet {
  readonly findPlayer: (author: PostAuthor) => Promise<string | undefined>;
  readonly recordAbsences: (
    messageId: string,
    player: string,
    ranges: readonly DayRange[],
  ) => Promise<void>;
  readonly removeAbsences: (messageId: string) => Promise<number>;
}

export interface AbsenceSheetDeps {
  readonly api: SheetsApi;
  readonly spreadsheetId: string;
}

const rosterTitle = "Roster";
const absencesTitle = "Absences";
const discordIdHeading = "Discord ID";
const messageIdColumn = 5;
const messageIdHeading = "Message ID";
const dateFormat = { numberFormat: { type: "DATE", pattern: "ddd d mmm yyyy" } } as const;
const isoDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const millisecondsPerDay = 86_400_000;
const sheetsDayZero = Date.UTC(1899, 11, 30);

function serialDay(isoDate: string): number {
  const match = isoDatePattern.exec(isoDate);
  if (match === null) {
    throw new Error("A day to record isn't a YYYY-MM-DD date.");
  }
  const [, year = "", month = "", day = ""] = match;
  const time = Date.UTC(
    Number.parseInt(year, 10),
    Number.parseInt(month, 10) - 1,
    Number.parseInt(day, 10),
  );
  return (time - sheetsDayZero) / millisecondsPerDay;
}

function dayCell(isoDate: string | undefined): CellData {
  return isoDate === undefined
    ? { userEnteredFormat: dateFormat }
    : { userEnteredValue: { numberValue: serialDay(isoDate) }, userEnteredFormat: dateFormat };
}

function rowsOfMessage(rows: readonly (readonly CellValue[])[], messageId: string): number[] {
  return rows.flatMap((row, index) =>
    index > 0 && row[messageIdColumn] === messageId ? [index] : [],
  );
}

function cellText(value: CellValue | undefined): string {
  return value === undefined ? "" : String(value);
}

function sameName(rosterName: string, discordName: string): boolean {
  return rosterName.trim().toLowerCase() === discordName.trim().toLowerCase();
}

function deleteRows(sheetId: number, rowIndexes: readonly number[]): SheetsRequest[] {
  return rowIndexes
    .toSorted((a, b) => b - a)
    .map((rowIndex) => ({
      deleteDimension: {
        range: { sheetId, dimension: "ROWS", startIndex: rowIndex, endIndex: rowIndex + 1 },
      },
    }));
}

export function createAbsenceSheet(deps: AbsenceSheetDeps): AbsenceSheet {
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  };

  const readTab = async (title: string) => {
    const spreadsheet = await deps.api.getSheets(deps.spreadsheetId);
    const tab = spreadsheet.sheets.find((sheet) => sheet.properties.title === title);
    const grid = tab?.properties.gridProperties;
    if (tab === undefined || grid === undefined) {
      throw new Error(`The officer sheet has no ${title} tab.`);
    }
    const read = await deps.api.batchGetValues(deps.spreadsheetId, [title]);
    return {
      sheetId: tab.properties.sheetId,
      rowCount: grid.rowCount,
      rows: read.valueRanges[0]?.values ?? [],
    };
  };

  return {
    findPlayer: (author) =>
      oneAtATime(async () => {
        const { sheetId, rowCount, rows } = await readTab(rosterTitle);
        const players = rows.slice(1).map((row, index) => ({ row, rowIndex: index + 1 }));
        const foundIdColumn = (rows[0] ?? []).findIndex((cell) => cell === discordIdHeading);
        const idColumn = foundIdColumn === -1 ? undefined : foundIdColumn;
        const idOf = (row: readonly CellValue[]): string =>
          idColumn === undefined ? "" : cellText(row[idColumn]);

        const byId = players.find(({ row }) => idOf(row) === author.id && cellText(row[0]) !== "");
        if (byId !== undefined) {
          return cellText(byId.row[0]);
        }
        const names = [author.nickname, author.globalName, author.username].flatMap((name) =>
          name === null || name.trim() === "" ? [] : [name],
        );
        const byName = names
          .map((name) =>
            players.find(({ row }) => idOf(row) === "" && sameName(cellText(row[0]), name)),
          )
          .find((match) => match !== undefined);
        if (byName === undefined) {
          return undefined;
        }

        const column = idColumn ?? Math.max(...rows.map((row) => row.length));
        const requests: SheetsRequest[] = [
          {
            updateCells: {
              start: { sheetId, rowIndex: byName.rowIndex, columnIndex: column },
              rows: [{ values: [{ userEnteredValue: { stringValue: author.id } }] }],
              fields: "userEnteredValue",
            },
          },
        ];
        if (idColumn === undefined) {
          requests.unshift(
            {
              repeatCell: {
                range: {
                  sheetId,
                  startRowIndex: 0,
                  endRowIndex: rowCount,
                  startColumnIndex: column,
                  endColumnIndex: column + 1,
                },
                cell: { userEnteredFormat: { numberFormat: { type: "TEXT" } } },
                fields: "userEnteredFormat.numberFormat",
              },
            },
            {
              updateCells: {
                start: { sheetId, rowIndex: 0, columnIndex: column },
                rows: [{ values: [{ userEnteredValue: { stringValue: discordIdHeading } }] }],
                fields: "userEnteredValue",
              },
            },
          );
        }
        await deps.api.batchUpdate(deps.spreadsheetId, { requests });
        return cellText(byName.row[0]);
      }),

    recordAbsences: (messageId, player, ranges) =>
      oneAtATime(async () => {
        const { sheetId, rowCount, rows } = await readTab(absencesTitle);
        const heading = rows[0]?.[messageIdColumn];
        if (heading !== undefined && heading !== "" && heading !== messageIdHeading) {
          throw new Error(
            "Column F of the Absences tab has another heading, so the bot won't write there.",
          );
        }
        const ownRows = rowsOfMessage(rows, messageId);
        const firstFreeRow = Math.max(rows.length, 1);
        const targetRows = ranges.map(
          (_, index) => ownRows[index] ?? firstFreeRow + index - ownRows.length,
        );
        const missingRows = Math.max(...targetRows, 0) + 1 - rowCount;

        const requests: SheetsRequest[] = [];
        if (heading !== messageIdHeading) {
          requests.push(
            {
              updateCells: {
                start: { sheetId, rowIndex: 0, columnIndex: messageIdColumn },
                rows: [{ values: [{ userEnteredValue: { stringValue: messageIdHeading } }] }],
                fields: "userEnteredValue",
              },
            },
            {
              updateDimensionProperties: {
                range: {
                  sheetId,
                  dimension: "COLUMNS",
                  startIndex: messageIdColumn,
                  endIndex: messageIdColumn + 1,
                },
                properties: { hiddenByUser: true },
                fields: "hiddenByUser",
              },
            },
          );
        }
        if (missingRows > 0) {
          requests.push({ appendDimension: { sheetId, dimension: "ROWS", length: missingRows } });
        }
        ranges.forEach((range, index) => {
          const rowIndex = targetRows[index] ?? firstFreeRow;
          requests.push(
            {
              updateCells: {
                start: { sheetId, rowIndex, columnIndex: 0 },
                rows: [
                  {
                    values: [
                      { userEnteredValue: { stringValue: player } },
                      dayCell(range.first),
                      dayCell(range.last === range.first ? undefined : range.last),
                    ],
                  },
                ],
                fields: "userEnteredValue,userEnteredFormat.numberFormat",
              },
            },
            {
              updateCells: {
                start: { sheetId, rowIndex, columnIndex: messageIdColumn },
                rows: [{ values: [{ userEnteredValue: { stringValue: messageId } }] }],
                fields: "userEnteredValue",
              },
            },
          );
        });
        requests.push(...deleteRows(sheetId, ownRows.slice(ranges.length)));
        await deps.api.batchUpdate(deps.spreadsheetId, { requests });
      }),

    removeAbsences: (messageId) =>
      oneAtATime(async () => {
        const { sheetId, rows } = await readTab(absencesTitle);
        const ownRows = rowsOfMessage(rows, messageId);
        if (ownRows.length > 0) {
          await deps.api.batchUpdate(deps.spreadsheetId, {
            requests: deleteRows(sheetId, ownRows),
          });
        }
        return ownRows.length;
      }),
  };
}
