import { createSign } from "node:crypto";
import { z } from "zod";

export interface ServiceAccountKey {
  readonly clientEmail: string;
  readonly privateKey: string;
}

export type CellValue = string | number | boolean;

export interface ValueRange {
  readonly range: string;
  readonly values?: readonly (readonly CellValue[])[] | undefined;
}

export interface BatchGetValuesResponse {
  readonly valueRanges: readonly ValueRange[];
}

export interface SheetProperties {
  readonly sheetId: number;
  readonly title: string;
  readonly gridProperties?: { readonly rowCount: number; readonly columnCount: number } | undefined;
}

export interface SpreadsheetSheets {
  readonly sheets: readonly { readonly properties: SheetProperties }[];
}

export type ExtendedValue = { readonly stringValue: string } | { readonly numberValue: number };

export type NumberFormat =
  | { readonly type: "DATE"; readonly pattern: string }
  | { readonly type: "TEXT" };

export interface CellData {
  readonly userEnteredValue?: ExtendedValue;
  readonly userEnteredFormat?: { readonly numberFormat: NumberFormat };
}

export interface GridCoordinate {
  readonly sheetId: number;
  readonly rowIndex: number;
  readonly columnIndex: number;
}

export interface GridRange {
  readonly sheetId: number;
  readonly startRowIndex: number;
  readonly endRowIndex: number;
  readonly startColumnIndex: number;
  readonly endColumnIndex: number;
}

export interface DimensionRange {
  readonly sheetId: number;
  readonly dimension: "ROWS" | "COLUMNS";
  readonly startIndex: number;
  readonly endIndex: number;
}

export type SheetsRequest =
  | {
      readonly updateCells: {
        readonly start: GridCoordinate;
        readonly rows: readonly { readonly values: readonly CellData[] }[];
        readonly fields: string;
      };
    }
  | {
      readonly repeatCell: {
        readonly range: GridRange;
        readonly cell: CellData;
        readonly fields: string;
      };
    }
  | { readonly deleteDimension: { readonly range: DimensionRange } }
  | {
      readonly appendDimension: {
        readonly sheetId: number;
        readonly dimension: "ROWS" | "COLUMNS";
        readonly length: number;
      };
    }
  | {
      readonly updateDimensionProperties: {
        readonly range: DimensionRange;
        readonly properties: { readonly hiddenByUser: boolean };
        readonly fields: "hiddenByUser";
      };
    };

export interface BatchUpdateBody {
  readonly requests: readonly SheetsRequest[];
}

export interface SheetsApi {
  readonly getSheets: (spreadsheetId: string) => Promise<SpreadsheetSheets>;
  readonly batchGetValues: (
    spreadsheetId: string,
    ranges: readonly string[],
  ) => Promise<BatchGetValuesResponse>;
  readonly batchUpdate: (spreadsheetId: string, body: BatchUpdateBody) => Promise<void>;
}

export interface GoogleSheetsApiDeps {
  readonly fetch: typeof fetch;
  readonly key: ServiceAccountKey;
  readonly now: () => Date;
}

const tokenUrl = "https://oauth2.googleapis.com/token";
const sheetsScope = "https://www.googleapis.com/auth/spreadsheets";
const sheetsApiUrl = "https://sheets.googleapis.com/v4/spreadsheets";
const tokenLifetimeSeconds = 3600;
const tokenRenewalMarginMs = 60_000;
const requestTimeoutMs = 30_000;
const retryWaitsMs = [1_000, 2_000];

type Repeat = "safe" | "only_if_refused";

function isWorthRetrying(status: number, repeat: Repeat): boolean {
  return status === 429 || (repeat === "safe" && status >= 500);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const tokenGrant = z.object({ access_token: z.string(), expires_in: z.number() });
const tokenRefusal = z.object({ error: z.string() });
const sheetsRefusal = z.object({ error: z.object({ status: z.string() }) });

const cellValue = z.union([z.string(), z.number(), z.boolean()]);
const batchGetValuesResponse = z.object({
  valueRanges: z.array(
    z.object({ range: z.string(), values: z.array(z.array(cellValue)).optional() }),
  ),
});
const spreadsheetSheets = z.object({
  sheets: z.array(
    z.object({
      properties: z.object({
        sheetId: z.number(),
        title: z.string(),
        gridProperties: z.object({ rowCount: z.number(), columnCount: z.number() }).optional(),
      }),
    }),
  ),
});

function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signedAssertion(key: ServiceAccountKey, issuedAtSeconds: number): string {
  const unsigned = `${base64UrlJson({ alg: "RS256", typ: "JWT" })}.${base64UrlJson({
    iss: key.clientEmail,
    scope: sheetsScope,
    aud: tokenUrl,
    iat: issuedAtSeconds,
    exp: issuedAtSeconds + tokenLifetimeSeconds,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.privateKey, "base64url");
  return `${unsigned}.${signature}`;
}

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => undefined);
}

async function sheetsFailure(response: Response): Promise<Error> {
  const refusal = sheetsRefusal.safeParse(await readJson(response));
  const status = refusal.success ? ` (${refusal.data.error.status})` : "";
  return new Error(`Google Sheets answered HTTP ${String(response.status)}${status}.`);
}

export function createGoogleSheetsApi(deps: GoogleSheetsApiDeps): SheetsApi {
  const send = async (url: string, init: RequestInit, repeat: Repeat): Promise<Response> => {
    for (const [attempt, nextWait] of [...retryWaitsMs, undefined].entries()) {
      try {
        const response = await deps.fetch(url, {
          ...init,
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        if (nextWait === undefined || !isWorthRetrying(response.status, repeat)) {
          return response;
        }
        await response.body?.cancel();
      } catch (error) {
        if (nextWait === undefined || repeat === "only_if_refused") {
          throw error;
        }
      }
      await wait(retryWaitsMs[attempt] ?? 0);
    }
    throw new Error("Google Sheets couldn't be reached.");
  };

  let cached: { readonly token: string; readonly renewAt: number } | undefined;

  const accessToken = async (): Promise<string> => {
    const now = deps.now().getTime();
    if (cached !== undefined && now < cached.renewAt) {
      return cached.token;
    }
    const response = await send(
      tokenUrl,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion: signedAssertion(deps.key, Math.floor(now / 1000)),
        }).toString(),
      },
      "safe",
    );
    if (!response.ok) {
      const refusal = tokenRefusal.safeParse(await readJson(response));
      const reason = refusal.success ? ` (${refusal.data.error})` : "";
      throw new Error(
        `Google refused the service account's token request: HTTP ${String(response.status)}${reason}.`,
      );
    }
    const grant = tokenGrant.parse(await response.json());
    cached = {
      token: grant.access_token,
      renewAt: now + grant.expires_in * 1000 - tokenRenewalMarginMs,
    };
    return grant.access_token;
  };

  const getJson = async (url: string): Promise<unknown> => {
    const response = await send(
      url,
      { headers: { authorization: `Bearer ${await accessToken()}` } },
      "safe",
    );
    if (!response.ok) {
      throw await sheetsFailure(response);
    }
    return response.json();
  };

  return {
    getSheets: async (spreadsheetId) => {
      const query = new URLSearchParams({
        fields: "sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))",
      });
      return spreadsheetSheets.parse(
        await getJson(`${sheetsApiUrl}/${encodeURIComponent(spreadsheetId)}?${query.toString()}`),
      );
    },
    batchGetValues: async (spreadsheetId, ranges) => {
      const query = new URLSearchParams([
        ...ranges.map((range) => ["ranges", range]),
        ["valueRenderOption", "UNFORMATTED_VALUE"],
        ["dateTimeRenderOption", "SERIAL_NUMBER"],
      ]);
      return batchGetValuesResponse.parse(
        await getJson(
          `${sheetsApiUrl}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query.toString()}`,
        ),
      );
    },
    batchUpdate: async (spreadsheetId, body) => {
      const response = await send(
        `${sheetsApiUrl}/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        },
        "only_if_refused",
      );
      if (!response.ok) {
        throw await sheetsFailure(response);
      }
    },
  };
}
