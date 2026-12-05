import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createGoogleSheetsApi } from "./google-sheets.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = {
  clientEmail: "made-up-bot@made-up-project.iam.gserviceaccount.com",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
};
const spreadsheetId = "made-up-spreadsheet";

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const tokenGranted = {
  access_token: "made-up-access-token",
  expires_in: 3599,
  token_type: "Bearer",
};
const noValues = {
  spreadsheetId,
  valueRanges: [{ range: "Absences!A1:Z1000", majorDimension: "ROWS" }],
};

function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

function fakeGoogle(sheetsReply: () => Response = () => json(200, noValues)) {
  return vi.fn<typeof fetch>((input) =>
    Promise.resolve(
      urlOf(input) === "https://oauth2.googleapis.com/token"
        ? json(200, tokenGranted)
        : sheetsReply(),
    ),
  );
}

function decodePart(part: string | undefined): unknown {
  return JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));
}

describe("createGoogleSheetsApi", () => {
  it("asks Google for a token with an assertion signed by the service account's key", async () => {
    const fetch = fakeGoogle();
    const now = new Date("2026-12-05T10:00:00Z");
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });

    await api.batchGetValues(spreadsheetId, ["Absences"]);

    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init?.method).toBe("POST");
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, claims, signature] = (form.get("assertion") ?? "").split(".");
    expect(decodePart(header)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(decodePart(claims)).toEqual({
      iss: "made-up-bot@made-up-project.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_796_464_800,
      exp: 1_796_468_400,
    });
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header ?? ""}.${claims ?? ""}`),
        publicKey,
        Buffer.from(signature ?? "", "base64url"),
      ),
    ).toBe(true);
  });
});

describe("createGoogleSheetsApi requests", () => {
  const now = new Date("2026-12-05T10:00:00Z");

  it("reads ranges unformatted, with dates as serial numbers, using the token", async () => {
    const fetch = fakeGoogle(() =>
      json(200, {
        spreadsheetId,
        valueRanges: [
          {
            range: "Roster!A1:Z1000",
            majorDimension: "ROWS",
            values: [["Player"], ["Brightwhisker"]],
          },
          {
            range: "Absences!A1:Z1000",
            majorDimension: "ROWS",
            values: [["Player"], ["Brightwhisker", 46391]],
          },
        ],
      }),
    );
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });

    const read = await api.batchGetValues(spreadsheetId, ["Roster", "Absences"]);

    const [url, init] = fetch.mock.calls[1] ?? [];
    expect(url).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/made-up-spreadsheet/values:batchGet?ranges=Roster&ranges=Absences&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER",
    );
    expect(init?.headers).toEqual({ authorization: "Bearer made-up-access-token" });
    expect(read).toEqual({
      valueRanges: [
        { range: "Roster!A1:Z1000", values: [["Player"], ["Brightwhisker"]] },
        { range: "Absences!A1:Z1000", values: [["Player"], ["Brightwhisker", 46391]] },
      ],
    });
  });

  it("reads a tab that isn't a grid, such as a chart moved to its own tab", async () => {
    const fetch = fakeGoogle(() =>
      json(200, {
        sheets: [
          { properties: { sheetId: 9, title: "Chart1" } },
          {
            properties: {
              sheetId: 7,
              title: "Absences",
              gridProperties: { rowCount: 1000, columnCount: 26 },
            },
          },
        ],
      }),
    );
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });

    const tabs = await api.getSheets(spreadsheetId);

    expect(tabs.sheets.map((sheet) => sheet.properties.title)).toEqual(["Chart1", "Absences"]);
  });

  it("reads each tab's ID, title and size", async () => {
    const fetch = fakeGoogle(() =>
      json(200, {
        sheets: [
          {
            properties: {
              sheetId: 7,
              title: "Absences",
              gridProperties: { rowCount: 1000, columnCount: 26 },
            },
          },
        ],
      }),
    );
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });

    const tabs = await api.getSheets(spreadsheetId);

    const [url] = fetch.mock.calls[1] ?? [];
    expect(url).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/made-up-spreadsheet?fields=sheets.properties%28sheetId%2Ctitle%2CgridProperties%28rowCount%2CcolumnCount%29%29",
    );
    expect(tabs).toEqual({
      sheets: [
        {
          properties: {
            sheetId: 7,
            title: "Absences",
            gridProperties: { rowCount: 1000, columnCount: 26 },
          },
        },
      ],
    });
  });

  it("sends a batch of changes as one request", async () => {
    const fetch = fakeGoogle(() => json(200, { spreadsheetId, replies: [{}] }));
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });
    const requests = [{ appendDimension: { sheetId: 7, dimension: "ROWS", length: 1 } }] as const;

    await api.batchUpdate(spreadsheetId, { requests });

    const [url, init] = fetch.mock.calls[1] ?? [];
    expect(url).toBe(
      "https://sheets.googleapis.com/v4/spreadsheets/made-up-spreadsheet:batchUpdate",
    );
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      authorization: "Bearer made-up-access-token",
      "content-type": "application/json",
    });
    expect(typeof init?.body === "string" ? JSON.parse(init.body) : undefined).toEqual({
      requests: [{ appendDimension: { sheetId: 7, dimension: "ROWS", length: 1 } }],
    });
  });

  it("reuses a token until a minute before it runs out", async () => {
    const fetch = fakeGoogle();
    let time = now;
    const api = createGoogleSheetsApi({ fetch, key, now: () => time });

    await api.batchGetValues(spreadsheetId, ["Absences"]);
    time = new Date("2026-12-05T10:58:58Z");
    await api.batchGetValues(spreadsheetId, ["Absences"]);
    time = new Date("2026-12-05T10:59:00Z");
    await api.batchGetValues(spreadsheetId, ["Absences"]);

    const tokenRequests = fetch.mock.calls.filter(
      ([url]) => url === "https://oauth2.googleapis.com/token",
    );
    expect(tokenRequests).toHaveLength(2);
  });

  it("fails naming Google's HTTP status and error status, without its message", async () => {
    const fetch = fakeGoogle(() =>
      json(403, {
        error: {
          code: 403,
          message: "The caller does not have permission",
          status: "PERMISSION_DENIED",
        },
      }),
    );
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });

    await expect(api.batchGetValues(spreadsheetId, ["Absences"])).rejects.toThrow(
      new Error("Google Sheets answered HTTP 403 (PERMISSION_DENIED)."),
    );
  });

  it("fails when Google refuses the service account's token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        json(400, { error: "invalid_grant", error_description: "Invalid JWT Signature." }),
      ),
    );
    const api = createGoogleSheetsApi({ fetch, key, now: () => now });

    await expect(api.batchGetValues(spreadsheetId, ["Absences"])).rejects.toThrow(
      new Error("Google refused the service account's token request: HTTP 400 (invalid_grant)."),
    );
  });
});
