// Writes public/family-import-template.xlsx, the blank sheet administrators fill in to add families
// (read back by lib/family-import.ts). Run `node scripts/build-family-template.mjs` after changing it.
import { writeFile } from "node:fs/promises";
import { crc32 } from "node:zlib";

const COLUMNS = [
  ["Family name", 18], ["Role", 10], ["First name", 16], ["Last name", 16], ["Email", 30], ["Phone", 16],
  ["Emergency contact name", 26], ["Emergency contact phone", 26], ["Birthdate", 14], ["Grade", 9],
];
const GRADES = "Pre-K,K,1,2,3,4,5,6,7,8,9,10,11,12";
const NOTE = "HOW TO FILL THIS IN. One row per person, and keep a family's rows together. "
  + "Needed on every row: Family name, Role (Adult or Child, from the list) and First name. Adults also need their own Email. "
  + "Everything else is optional: Last name only if it differs from the family name, Birthdate like 3/14/2018, "
  + "Grade only if it differs from what the birthdate gives. Two unrelated families with the same last name? "
  + "Leave a blank row between them. This note is ignored when the file is imported.";
const LAST_ROW = 1000;

const xml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const letter = (index) => String.fromCharCode(65 + index);
const text = (ref, value, style) => `<c r="${ref}" t="inlineStr" s="${style}"><is><t>${xml(value)}</t></is></c>`;
const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006";

// Column styles: 3 keeps what is typed as text (leading zeros in phone numbers), 4 shows a date.
const columnStyle = (name) => (name === "Birthdate" ? 4 : 3);
const list = (column, options, title) =>
  `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorTitle="${title}" error="Choose ${title} from the list." sqref="${column}3:${column}${LAST_ROW}"><formula1>"${options}"</formula1></dataValidation>`;

const sheet = `${head}<worksheet xmlns="${main}">`
  + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A3" sqref="A3"/></sheetView></sheetViews>'
  + '<sheetFormatPr defaultRowHeight="15"/><cols>'
  + COLUMNS.map(([name, width], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1" style="${columnStyle(name)}"/>`).join("")
  + '</cols><sheetData>'
  + `<row r="1" ht="66" customHeight="1">${text("A1", NOTE, 1)}</row>`
  + `<row r="2">${COLUMNS.map(([name], i) => text(`${letter(i)}2`, name, 2)).join("")}</row>`
  + `</sheetData><mergeCells count="1"><mergeCell ref="A1:${letter(COLUMNS.length - 1)}1"/></mergeCells>`
  + `<dataValidations count="2">${list("B", "Adult,Child", "Adult or Child")}${list(letter(COLUMNS.length - 1), GRADES, "a grade")}</dataValidations>`
  + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';

const styles = `${head}<styleSheet xmlns="${main}">`
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF4E3DC"/><bgColor indexed="64"/></patternFill></fill></fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="5">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>'
  + '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>'
  + '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

const parts = {
  "[Content_Types].xml": `${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  "_rels/.rels": `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  "xl/workbook.xml": `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Families" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
  "xl/worksheets/sheet1.xml": sheet,
  "xl/styles.xml": styles,
};

/** A zip with nothing compressed, which is all a file this small needs. */
function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8"), path = Buffer.from(name, "utf8"), sum = crc32(data);
    const entry = Buffer.alloc(30);
    entry.writeUInt32LE(0x04034b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(0x21, 12);
    entry.writeUInt32LE(sum, 14); entry.writeUInt32LE(data.length, 18); entry.writeUInt32LE(data.length, 22); entry.writeUInt16LE(path.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0x21, 14);
    record.writeUInt32LE(sum, 16); record.writeUInt32LE(data.length, 20); record.writeUInt32LE(data.length, 24); record.writeUInt16LE(path.length, 28);
    record.writeUInt32LE(offset, 42);
    local.push(entry, path, data); central.push(record, path);
    offset += entry.length + path.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

await writeFile(new URL("../public/family-import-template.xlsx", import.meta.url), zip(parts));
