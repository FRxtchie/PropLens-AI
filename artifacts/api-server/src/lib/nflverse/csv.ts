import { gunzipSync } from "node:zlib";

/** Minimal RFC 4180 parser: quoted fields, escaped quotes, embedded commas/newlines, CRLF. */
export function parseCsv(text: string): { header: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === 34) {
        if (text.charCodeAt(i + 1) === 34) { field += '"'; i++; } else quoted = false;
      } else field += text[i];
      continue;
    }
    if (c === 34) quoted = true;
    else if (c === 44) { row.push(field); field = ""; }
    else if (c === 10 || c === 13) {
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += text[i];
  }
  if (field !== "" || row.length) { row.push(field); if (row.length > 1 || row[0] !== "") rows.push(row); }
  const header = (rows.shift() ?? []).map((h) => h.replace(/^\uFEFF/, ""));
  return { header, rows };
}

export type CsvRecord = Record<string, string>;

export function parseCsvRecords(buf: Buffer, gz: boolean): CsvRecord[] {
  const text = (gz ? gunzipSync(buf) : buf).toString("utf8");
  const { header, rows } = parseCsv(text);
  return rows.map((r) => {
    const rec: CsvRecord = {};
    for (let i = 0; i < header.length; i++) rec[header[i]!] = r[i] ?? "";
    return rec;
  });
}

const NUMERIC = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
export const isBlank = (v: string | undefined) => v === undefined || v === "" || v === "NA";

/** Blank/NA => undefined (missing). "0" => 0 (a real zero). Non-numeric text is preserved as text. */
export function cell(v: string | undefined): number | string | undefined {
  if (isBlank(v)) return undefined;
  return NUMERIC.test(v!) ? Number(v) : v!;
}

export function intOrNull(v: string | undefined): number | null {
  const x = cell(v);
  return typeof x === "number" ? Math.trunc(x) : null;
}
export function textOrNull(v: string | undefined): string | null {
  return isBlank(v) ? null : v!;
}

export function statsFrom(rec: CsvRecord, skip: ReadonlySet<string>): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (skip.has(k)) continue;
    const x = cell(v);
    if (x !== undefined) out[k] = x;
  }
  return out;
}
