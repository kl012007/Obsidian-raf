import { strToU8, zipSync } from "fflate";
import type { Cell, Table } from "./table";

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
/** The most that Excel takes in one cell. */
const LONGEST = 32767;

/** An Excel workbook with a sheet for each table. The top row stays in view and has filters. */
export function writeXlsx(tables: Table[]): Uint8Array {
  const sheets = tables.map((t, i) => ({ id: i + 1, name: escape(t.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31)), xml: sheet(t) }));
  const part = (type: string) => `application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${part("sheet.main")}"/><Override PartName="/xl/styles.xml" ContentType="${part("styles")}"/>${sheets.map((s) => `<Override PartName="/xl/worksheets/sheet${s.id}.xml" ContentType="${part("worksheet")}"/>`).join("")}</Types>`,
    "_rels/.rels": `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${DOC}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="${DOC}"><sheets>${sheets.map((s) => `<sheet name="${s.name}" sheetId="${s.id}" r:id="rId${s.id}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${PACKAGE}/relationships">${sheets.map((s) => `<Relationship Id="rId${s.id}" Type="${DOC}/worksheet" Target="worksheets/sheet${s.id}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${DOC}/styles" Target="styles.xml"/></Relationships>`,
    // Formats of cells: 0 plain, 1 heading, 2 date, 3 text of several lines.
    "xl/styles.xml": `<styleSheet xmlns="${MAIN}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
  for (const s of sheets) files[`xl/worksheets/sheet${s.id}.xml`] = s.xml;
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(HEAD + xml)])));
}

function sheet({ columns, rows }: Table): string {
  const last = letters(Math.max(0, columns.length - 1));
  const widths = columns.map((c, x) => Math.min(48, Math.max(8, c.length + 4, ...rows.slice(0, 500).map((r) => Math.max(...String(r[x] ?? "").split("\n").map((l) => l.length)) + 2))));
  const line = (cells: Cell[], y: number, heading = false) => `<row r="${y}">${cells.map((c, x) => cellXml(c, `${letters(x)}${y}`, heading)).join("")}</row>`;
  return (
    `<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${line(columns, 1, true)}${rows.map((r, i) => line(r, i + 2)).join("")}</sheetData><autoFilter ref="A1:${last}${rows.length + 1}"/></worksheet>`
  );
}

function cellXml(cell: Cell, at: string, heading: boolean): string {
  if (cell === null || cell === "" || cell instanceof Uint8Array) return "";
  if (typeof cell === "boolean") return `<c r="${at}" t="b"><v>${Number(cell)}</v></c>`;
  if (typeof cell === "number") return Number.isFinite(cell) ? `<c r="${at}"><v>${cell}</v></c>` : "";
  const day = heading ? null : dayNumber(cell);
  if (day) return `<c r="${at}" s="2"><v>${day}</v></c>`;
  const text = cell.length > LONGEST ? `${cell.slice(0, LONGEST - 1)}…` : cell;
  return `<c r="${at}" t="inlineStr"${heading ? ' s="1"' : text.includes("\n") ? ' s="3"' : ""}><is><t xml:space="preserve">${escape(text)}</t></is></c>`;
}

/** Excel counts days, so that "2026-12-26" can be sorted and filtered as a date. */
function dayNumber(text: string): number | null {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return null;
  const time = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text) return null;
  const days = time / 86_400_000 + 25569;
  return days > 60 ? days : null; // before that Excel has a leap day that never was
}

function letters(n: number): string {
  let s = "";
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

const escape = (s: string): string =>
  s
    .replace(/_x[0-9a-f]{4}_/gi, "_x005F$&") // Excel would read these as a character's number
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
