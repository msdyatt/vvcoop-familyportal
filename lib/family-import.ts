// Families added ahead of their invitation: the spreadsheet template, and reading a filled-in copy.
// One row per person; rows that share a family name (and household number, if used) make one household.
// The edge function checks everything again (supabase/functions/_shared/add-family.ts).

export type NewAdult = { name: string; email: string; phone?: string; emergencyName?: string; emergencyPhone?: string };
export type NewChild = { firstName: string; lastName?: string; birthdate?: string; grade?: string };
export type NewFamily = { familyName: string; adults: NewAdult[]; children: NewChild[] };

export type ImportFamily = NewFamily & { key: string; label: string; rows: number[]; problems: ImportProblem[] };
export type ImportProblem = { row: number; message: string };
export type ImportResult = { families: ImportFamily[]; problems: ImportProblem[] };

export const IMPORT_GRADES = ["Pre-K", "K", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];

export const TEMPLATE_COLUMNS = [
  "Family name", "Household number", "Role", "First name", "Last name", "Email", "Phone",
  "Emergency contact name", "Emergency contact phone", "Birthdate", "Grade",
] as const;

/** Rows that show the shape. Their addresses are refused on import, so they cannot be added by mistake. */
export const TEMPLATE_EXAMPLES: string[][] = [
  ["Rivera", "", "Adult", "Jordan", "", "jordan@example.com", "555-0100", "Pat Rivera", "555-0199", "", ""],
  ["Rivera", "", "Adult", "Sam", "Ortiz", "sam@example.com", "555-0101", "", "", "", ""],
  ["Rivera", "", "Child", "Maya", "", "", "", "", "", "3/14/2018", ""],
  ["Rivera", "", "Child", "Leo", "", "", "", "", "", "2020-09-02", "K"],
];

/** The template as rows: the column names, then the examples. */
export const templateRows = (): string[][] => [[...TEMPLATE_COLUMNS], ...TEMPLATE_EXAMPLES];

/** Comma-separated values as Excel, Numbers and Google Sheets write them: quoted cells, doubled quotes, any line ending. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === ",") { row.push(cell); cell = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const isRealDate = (year: number, month: number, day: number) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

/** "2018-03-14" or "3/14/2018" (and "3/14/18") to "2018-03-14"; null when it is not a date that has happened. */
export function readBirthdate(value: string, today = new Date()): string | null {
  const text = value.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  if (!iso && !us) return null;
  const month = Number(iso ? iso[2] : us![1]), day = Number(iso ? iso[3] : us![2]);
  let year = Number(iso ? iso[1] : us![3]);
  if (us && us[3].length === 2) year += 2000 + year > today.getFullYear() ? 1900 : 2000;
  if (!isRealDate(year, month, day) || year < 1900 || Date.UTC(year, month - 1, day) > today.getTime()) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** "kindergarten", "3rd", "Grade 5", "pre k" to the portal's grade names; null when it is none of them. */
export function readGrade(value: string): string | null {
  const text = value.trim().toLowerCase().replace(/^grade\s+/, "").replace(/\s+grade$/, "");
  if (["pre-k", "prek", "pre k", "preschool"].includes(text)) return "Pre-K";
  if (["k", "kinder", "kindergarten"].includes(text)) return "K";
  const number = /^(\d{1,2})(st|nd|rd|th)?$/.exec(text)?.[1];
  return number && IMPORT_GRADES.includes(String(Number(number))) ? String(Number(number)) : null;
}

export const isEmail = (value: string) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value);

const ADULT_ROLES = ["adult", "parent", "guardian", "mom", "dad", "mother", "father"];
const CHILD_ROLES = ["child", "kid", "student"];

const headerKey = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");

/** Reads a filled-in template. Problems are reported by spreadsheet row number (the header is row 1). */
export function readFamilyRows(rows: string[][], today = new Date()): ImportResult {
  const header = (rows[0] ?? []).map(headerKey);
  const at = new Map(TEMPLATE_COLUMNS.map((name) => [name, header.indexOf(headerKey(name))]));
  const missing = (["Family name", "Role", "First name", "Email"] as const).filter((name) => at.get(name)! < 0);
  if (missing.length) {
    return { families: [], problems: [{ row: 1, message: `The first row is missing the column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}. Start from the template.` }] };
  }

  const families = new Map<string, ImportFamily>();
  const emails = new Map<string, number>();
  const problems: ImportProblem[] = [];

  rows.slice(1).forEach((cells, index) => {
    const row = index + 2;
    const get = (name: (typeof TEMPLATE_COLUMNS)[number]) => (cells[at.get(name)!] ?? "").trim();
    if (cells.every((cell) => !cell.trim())) return;

    const familyName = get("Family name");
    if (!familyName) { problems.push({ row, message: "No family name, so this row was left out." }); return; }
    const number = get("Household number");
    const key = `${familyName.toLowerCase()}|${number.toLowerCase()}`;
    let family = families.get(key);
    if (!family) {
      family = { key, label: number ? `${familyName} (${number})` : familyName, familyName, adults: [], children: [], rows: [], problems: [] };
      families.set(key, family);
    }
    family.rows.push(row);
    const fail = (message: string) => family!.problems.push({ row, message });

    const firstName = get("First name");
    if (!firstName) fail("No first name.");
    const role = get("Role").toLowerCase();
    const lastName = get("Last name");

    if (ADULT_ROLES.includes(role)) {
      const email = get("Email").toLowerCase();
      if (!email) fail("An adult needs an email address, because it is how they sign in.");
      else if (!isEmail(email)) fail(`"${email}" is not an email address.`);
      else if (email.endsWith("@example.com")) fail("This is one of the template's example rows. Delete it.");
      else if (emails.has(email)) fail(`${email} is also on row ${emails.get(email)}. Each adult needs their own address.`);
      else emails.set(email, row);
      family.adults.push({
        name: `${firstName} ${lastName || familyName}`.trim(), email,
        phone: get("Phone") || undefined,
        emergencyName: get("Emergency contact name") || undefined,
        emergencyPhone: get("Emergency contact phone") || undefined,
      });
    } else if (CHILD_ROLES.includes(role)) {
      const birthText = get("Birthdate"), gradeText = get("Grade");
      const birthdate = birthText ? readBirthdate(birthText, today) : null;
      const grade = gradeText ? readGrade(gradeText) : null;
      if (birthText && !birthdate) fail(`"${birthText}" is not a birthdate. Use 3/14/2018 or 2018-03-14.`);
      if (gradeText && !grade) fail(`"${gradeText}" is not a grade. Use Pre-K, K or 1 to 12.`);
      family.children.push({ firstName, lastName: lastName || undefined, birthdate: birthdate ?? undefined, grade: grade ?? undefined });
    } else {
      fail(role ? `Role "${get("Role")}" should be Adult or Child.` : "No role. Put Adult or Child.");
    }
  });

  const list = [...families.values()];
  for (const family of list) {
    if (!family.adults.length) family.problems.push({ row: family.rows[0], message: "No adult in this household. Add at least one adult with an email address." });
  }
  return { families: list, problems };
}
