import type {
  BatchUpdateBody,
  CellData,
  CellValue,
  NumberFormat,
  SheetsApi,
  SheetsRequest,
} from "./google-sheets.ts";

export interface FakeTab {
  readonly title: string;
  readonly sheetId: number;
  readonly rows: readonly (readonly CellValue[])[];
  readonly rowCount?: number;
  readonly columnCount?: number;
  readonly lastDayFormulaColumn?: number;
}

interface TabState {
  readonly title: string;
  readonly sheetId: number;
  cells: (CellValue | undefined)[][];
  formats: (NumberFormat | undefined)[][];
  columnCount: number;
  hiddenColumns: Set<number>;
  readonly lastDayFormulaColumn: number | undefined;
  formulaBroken: boolean;
}

export interface FakeSheets {
  readonly api: SheetsApi;
  readonly batches: BatchUpdateBody[];
  readonly values: (title: string) => CellValue[][];
  readonly numberFormat: (
    title: string,
    rowIndex: number,
    columnIndex: number,
  ) => NumberFormat | undefined;
  readonly hiddenColumns: (title: string) => number[];
  readonly rowCount: (title: string) => number;
  readonly reads: () => number;
}

const lastDayHeading = "Last day (calc)";

function isEmpty(value: CellValue | undefined): boolean {
  return value === undefined || value === "";
}

function emptyRow<T>(length: number): (T | undefined)[] {
  return Array.from({ length }, () => undefined);
}

function columnLetter(index: number): string {
  return String.fromCharCode("A".charCodeAt(0) + index);
}

function displayedRows(tab: TabState): CellValue[][] {
  const rows = tab.cells.map((row, rowIndex) =>
    row.map((cell, columnIndex) => {
      if (columnIndex !== tab.lastDayFormulaColumn) {
        return cell;
      }
      if (tab.formulaBroken) {
        return rowIndex === 0 ? "#REF!" : cell;
      }
      if (rowIndex === 0) {
        return lastDayHeading;
      }
      const [player, first, last] = row;
      if (isEmpty(player)) {
        return undefined;
      }
      return isEmpty(last) ? first : last;
    }),
  );
  const trimmed = rows.map((row) => {
    const end = row.findLastIndex((cell) => !isEmpty(cell)) + 1;
    return row.slice(0, end).map((cell) => cell ?? "");
  });
  const lastRow = trimmed.findLastIndex((row) => row.length > 0) + 1;
  return trimmed.slice(0, lastRow);
}

function cellValueOf(cell: CellData): CellValue | undefined {
  const value = cell.userEnteredValue;
  if (value === undefined) {
    return undefined;
  }
  return "stringValue" in value
    ? value.stringValue === ""
      ? undefined
      : value.stringValue
    : value.numberValue;
}

function invalid(reason: string): Error {
  return new Error(`Google Sheets answered HTTP 400 (INVALID_ARGUMENT): ${reason}`);
}

function applyRequest(tabs: Map<number, TabState>, request: SheetsRequest): void {
  const tabOf = (sheetId: number): TabState => {
    const tab = tabs.get(sheetId);
    if (tab === undefined) {
      throw invalid(`no sheet with ID ${String(sheetId)}`);
    }
    return tab;
  };
  if ("updateCells" in request) {
    const { start, rows, fields } = request.updateCells;
    const tab = tabOf(start.sheetId);
    const writesValues = fields.split(",").includes("userEnteredValue");
    const writesFormat = fields.split(",").includes("userEnteredFormat.numberFormat");
    if (!writesValues && !writesFormat) {
      throw invalid(`unsupported fields "${fields}"`);
    }
    rows.forEach((row, rowOffset) => {
      const rowIndex = start.rowIndex + rowOffset;
      row.values.forEach((cell, columnOffset) => {
        const columnIndex = start.columnIndex + columnOffset;
        const cellsRow = tab.cells[rowIndex];
        const formatsRow = tab.formats[rowIndex];
        if (cellsRow === undefined || formatsRow === undefined || columnIndex >= tab.columnCount) {
          throw invalid(
            `row ${String(rowIndex)}, column ${String(columnIndex)} is outside the grid`,
          );
        }
        if (columnIndex === tab.lastDayFormulaColumn) {
          tab.formulaBroken = true;
        }
        if (writesValues) {
          cellsRow[columnIndex] = cellValueOf(cell);
        }
        if (writesFormat) {
          formatsRow[columnIndex] = cell.userEnteredFormat?.numberFormat;
        }
      });
    });
    return;
  }
  if ("repeatCell" in request) {
    const { range, cell, fields } = request.repeatCell;
    const tab = tabOf(range.sheetId);
    if (fields !== "userEnteredFormat.numberFormat") {
      throw invalid(`the fake only repeats number formats, not "${fields}"`);
    }
    if (range.endRowIndex > tab.formats.length || range.endColumnIndex > tab.columnCount) {
      throw invalid("the range to repeat is outside the grid");
    }
    for (let rowIndex = range.startRowIndex; rowIndex < range.endRowIndex; rowIndex += 1) {
      const formatsRow = tab.formats[rowIndex];
      for (let column = range.startColumnIndex; column < range.endColumnIndex; column += 1) {
        if (formatsRow !== undefined) {
          formatsRow[column] = cell.userEnteredFormat?.numberFormat;
        }
      }
    }
    return;
  }
  if ("deleteDimension" in request) {
    const { range } = request.deleteDimension;
    const tab = tabOf(range.sheetId);
    if (range.dimension !== "ROWS") {
      throw invalid("the fake only deletes rows");
    }
    if (
      range.startIndex < 0 ||
      range.endIndex > tab.cells.length ||
      range.startIndex >= range.endIndex
    ) {
      throw invalid("rows to delete are outside the grid");
    }
    tab.cells.splice(range.startIndex, range.endIndex - range.startIndex);
    tab.formats.splice(range.startIndex, range.endIndex - range.startIndex);
    return;
  }
  if ("appendDimension" in request) {
    const { sheetId, dimension, length } = request.appendDimension;
    const tab = tabOf(sheetId);
    if (dimension !== "ROWS") {
      throw invalid("the fake only appends rows");
    }
    for (let added = 0; added < length; added += 1) {
      tab.cells.push(emptyRow(tab.columnCount));
      tab.formats.push(emptyRow(tab.columnCount));
    }
    return;
  }
  const { range, properties } = request.updateDimensionProperties;
  const tab = tabOf(range.sheetId);
  if (range.dimension !== "COLUMNS") {
    throw invalid("the fake only hides columns");
  }
  for (let column = range.startIndex; column < range.endIndex; column += 1) {
    if (properties.hiddenByUser) {
      tab.hiddenColumns.add(column);
    } else {
      tab.hiddenColumns.delete(column);
    }
  }
}

function cloneTab(tab: TabState): TabState {
  return {
    ...tab,
    cells: tab.cells.map((row) => [...row]),
    formats: tab.formats.map((row) => [...row]),
    hiddenColumns: new Set(tab.hiddenColumns),
  };
}

export function createFakeSheets(spreadsheetId: string, tabs: readonly FakeTab[]): FakeSheets {
  let state = new Map(
    tabs.map((tab): [number, TabState] => {
      const columnCount = tab.columnCount ?? 26;
      const rowCount = tab.rowCount ?? 1000;
      const cells = Array.from({ length: rowCount }, (_, rowIndex) => {
        const row = emptyRow<CellValue>(columnCount);
        (tab.rows[rowIndex] ?? []).forEach((value, columnIndex) => {
          row[columnIndex] = isEmpty(value) ? undefined : value;
        });
        return row;
      });
      return [
        tab.sheetId,
        {
          title: tab.title,
          sheetId: tab.sheetId,
          cells,
          formats: Array.from({ length: rowCount }, () => emptyRow<NumberFormat>(columnCount)),
          columnCount,
          hiddenColumns: new Set(
            tab.lastDayFormulaColumn === undefined ? [] : [tab.lastDayFormulaColumn],
          ),
          lastDayFormulaColumn: tab.lastDayFormulaColumn,
          formulaBroken: false,
        },
      ];
    }),
  );
  const batches: BatchUpdateBody[] = [];
  let reads = 0;

  const tabNamed = (title: string): TabState => {
    const tab = [...state.values()].find((candidate) => candidate.title === title);
    if (tab === undefined) {
      throw invalid(`Unable to parse range: ${title}`);
    }
    return tab;
  };
  const checkSpreadsheet = (id: string): void => {
    if (id !== spreadsheetId) {
      throw new Error("Google Sheets answered HTTP 404 (NOT_FOUND).");
    }
  };

  const api: SheetsApi = {
    getSheets: async (id) => {
      reads += 1;
      await Promise.resolve();
      checkSpreadsheet(id);
      return {
        sheets: [...state.values()].map((tab) => ({
          properties: {
            sheetId: tab.sheetId,
            title: tab.title,
            gridProperties: { rowCount: tab.cells.length, columnCount: tab.columnCount },
          },
        })),
      };
    },
    batchGetValues: async (id, ranges) => {
      reads += 1;
      await Promise.resolve();
      checkSpreadsheet(id);
      return {
        valueRanges: ranges.map((range) => {
          const tab = tabNamed(range);
          const values = displayedRows(tab);
          return {
            range: `${tab.title}!A1:${columnLetter(tab.columnCount - 1)}${String(tab.cells.length)}`,
            ...(values.length > 0 ? { values } : {}),
          };
        }),
      };
    },
    batchUpdate: async (id, body) => {
      await Promise.resolve();
      checkSpreadsheet(id);
      const next = new Map([...state].map(([sheetId, tab]) => [sheetId, cloneTab(tab)]));
      for (const request of body.requests) {
        applyRequest(next, request);
      }
      state = next;
      batches.push(body);
    },
  };

  return {
    api,
    batches,
    values: (title) => displayedRows(tabNamed(title)),
    numberFormat: (title, rowIndex, columnIndex) =>
      tabNamed(title).formats[rowIndex]?.[columnIndex],
    hiddenColumns: (title) => [...tabNamed(title).hiddenColumns].toSorted((a, b) => a - b),
    rowCount: (title) => tabNamed(title).cells.length,
    reads: () => reads,
  };
}
