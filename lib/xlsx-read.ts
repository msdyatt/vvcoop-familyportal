// Reads the rows of an Excel workbook: enough for the family import, which only needs the text of
// each cell. An .xlsx file is a zip of XML parts; the browser can unzip it without a library.

const MAX_PART_BYTES = 8_000_000;
const MAX_ROWS = 5000;
const MAX_COLUMNS = 60;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PART_BYTES) throw new Error("That spreadsheet is too large to be a family list.");
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

/** The zip's files, read from its central directory. */
async function unzip(buffer: ArrayBuffer, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("That file is not an Excel spreadsheet.");
  const files = new Map<string, string>();
  const decoder = new TextDecoder();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true), nameLength = view.getUint16(at + 28, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const local = view.getUint32(at + 42, true);
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (!wanted(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new Error("That spreadsheet is packed in a way that cannot be read here. Save it as CSV instead.");
    files.set(name, decoder.decode(method === 8 ? await inflate(data) : data));
  }
  return files;
}

const unescape = (text: string) => text.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (whole, code: string) => {
  if (code[0] === "#") {
    const point = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  }
  return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[code.toLowerCase()] ?? whole;
});

/** Every element with this name: its attributes and what is inside it. */
function elements(xml: string, name: string): { attributes: string; inner: string }[] {
  const pattern = new RegExp(`<(?:\\w+:)?${name}(?![\\w:])([^>]*?)(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g");
  return [...xml.matchAll(pattern)].map((match) => ({ attributes: match[1], inner: match[2] ?? "" }));
}
const attribute = (attributes: string, name: string) => unescape(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1] ?? "");
/** The text of a string item, joining formatted runs and leaving out pronunciation guides. */
const textOf = (inner: string) => elements(inner.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t").map((t) => unescape(t.inner)).join("");

const columnIndex = (ref: string) => [...ref.replace(/[^A-Z]/g, "")].reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0) - 1;

/**
 * The first sheet (or the one named "Families") as rows of cell text. Row numbers are kept: row 5
 * of the sheet is at index 4, and rows with nothing in them are empty. Dates arrive as Excel's day
 * numbers; lib/family-import.ts turns them into dates in the Birthdate column.
 */
export async function readXlsx(buffer: ArrayBuffer): Promise<string[][]> {
  const files = await unzip(buffer, (name) => /^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(name));
  const workbook = files.get("xl/workbook.xml");
  if (!workbook) throw new Error("That file is not an Excel spreadsheet.");
  // Old Mac workbooks count days from 1904; reading them as usual would shift birthdates by four years.
  if (elements(workbook, "workbookPr").some((item) => /^(1|true)$/.test(attribute(item.attributes, "date1904")))) {
    throw new Error("This workbook uses the 1904 date system. Save it as CSV and choose that file.");
  }
  const sheets = elements(workbook, "sheet");
  const chosen = sheets.find((item) => attribute(item.attributes, "name").toLowerCase() === "families") ?? sheets[0];
  const id = chosen ? attribute(chosen.attributes, "r:id") : "";
  const target = elements(files.get("xl/_rels/workbook.xml.rels") ?? "", "Relationship").find((item) => attribute(item.attributes, "Id") === id);
  const path = target ? attribute(target.attributes, "Target").replace(/^\/?(xl\/)?/, "xl/") : "xl/worksheets/sheet1.xml";
  const sheet = files.get(path);
  if (!sheet) throw new Error("That spreadsheet has no sheet to read.");

  const shared = elements(files.get("xl/sharedStrings.xml") ?? "", "si").map((item) => textOf(item.inner));
  const rows: string[][] = [];
  let next = 0;
  for (const row of elements(sheet, "row")) {
    const index = attribute(row.attributes, "r") ? Number(attribute(row.attributes, "r")) - 1 : next;
    next = index + 1;
    if (!(index >= 0 && index < MAX_ROWS)) continue;
    const cells: string[] = [];
    let column = 0;
    for (const cell of elements(row.inner, "c")) {
      const ref = attribute(cell.attributes, "r");
      const at = ref ? columnIndex(ref) : column;
      column = at + 1;
      if (!(at >= 0 && at < MAX_COLUMNS)) continue;
      const type = attribute(cell.attributes, "t");
      const value = unescape(elements(cell.inner, "v")[0]?.inner ?? "");
      const text = type === "s" ? shared[Number(value)] ?? "" : type === "inlineStr" ? textOf(cell.inner) : value;
      if (text !== "") cells[at] = text;
    }
    rows[index] = Array.from(cells, (cell) => cell ?? "");
  }
  return Array.from(rows, (row) => row ?? []);
}
