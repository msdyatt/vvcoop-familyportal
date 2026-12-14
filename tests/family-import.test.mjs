// The family spreadsheet: the blank template, and reading a filled-in copy back (lib/family-import.ts, lib/xlsx-read.ts).
// lib/*.ts is TypeScript, so it is compiled to a temp folder first.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import ts from "typescript";

const dir = await mkdtemp(path.join(tmpdir(), "family-import-"));
for (const name of ["family-import", "xlsx-read"]) {
  const source = await readFile(new URL(`../lib/${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  await writeFile(path.join(dir, `${name}.mjs`), outputText);
}
const lib = await import(pathToFileURL(path.join(dir, "family-import.mjs")).href);
const { readXlsx } = await import(pathToFileURL(path.join(dir, "xlsx-read.mjs")).href);
const fileRows = async (file) => {
  const bytes = await readFile(new URL(file, import.meta.url));
  return readXlsx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};

const TODAY = new Date(2026, 11, 14);
const HEADER = lib.TEMPLATE_COLUMNS.join(",");
const read = (...lines) => lib.readFamilyRows(lib.parseCsv([HEADER, ...lines].join("\r\n")), TODAY);
const messages = (family) => family.problems.map((p) => `${p.row}: ${p.message}`);

test("the template is blank: a note, then the column names, and dropdowns for role and grade", async () => {
  const rows = await fileRows("../public/family-import-template.xlsx");
  assert.equal(rows.length, 2);
  assert.match(rows[0][0], /HOW TO FILL THIS IN/);
  assert.deepEqual(rows[1], [...lib.TEMPLATE_COLUMNS]);
  assert.deepEqual(lib.readFamilyRows(rows, TODAY), { families: [], problems: [] });
  const raw = await readFile(new URL("../public/family-import-template.xlsx", import.meta.url), "latin1");
  assert.ok(raw.includes('<formula1>"Adult,Child"</formula1>'));
});

test("a workbook saved by another program: shared strings, compression, a real date cell", async () => {
  const result = lib.readFamilyRows(await fileRows("./fixtures/families-filled.xlsx"), TODAY);
  assert.equal(result.problems.length, 0);
  assert.equal(result.families.length, 1);
  const [family] = result.families;
  assert.deepEqual(family.problems, []);
  assert.deepEqual(family.adults.map((a) => [a.name, a.email, a.phone]), [["Jordan O'Neil & Co", "jordan@family.test", "0555 0100"]]);
  assert.deepEqual(family.children.map((c) => [c.firstName, c.birthdate, c.grade]), [["Maya", "2018-03-14", undefined], ["Zo\u00eb", undefined, "3"]]);
});

test("rows with the same family name are one household, and adults take that surname", () => {
  const { families } = read(
    "Rivera,Adult,Jordan,,Jordan@Family.test,555-0100,,,,",
    "Rivera,Adult,Sam,Ortiz,sam@family.test,,,,,",
    "rivera,child,Maya,,,,,,3/14/18,",
    ",,,,,,,,,,",
  );
  assert.equal(families.length, 1);
  assert.deepEqual(families[0].adults.map((a) => [a.name, a.email]), [["Jordan Rivera", "jordan@family.test"], ["Sam Ortiz", "sam@family.test"]]);
  assert.deepEqual(families[0].children[0], { firstName: "Maya", lastName: undefined, birthdate: "2018-03-14", grade: undefined });
  assert.equal(families[0].problems.length, 0);
});

test("a blank row separates two families with one name, and the preview says there are two", () => {
  const { families } = read("Smith,Adult,A,,a@x.test,,,,,", ",,,,,,,,,", "Smith,Adult,B,,b@x.test,,,,,");
  assert.deepEqual(families.map((f) => f.label), ["Smith (row 2)", "Smith (row 4)"]);
  assert.match(families[0].note, /another Smith household/);
});

test("quoted cells, a byte order mark and columns in another order", () => {
  const rows = lib.parseCsv('﻿Email,First name,Role,Family name,Phone\r\na@x.test,"Ann ""Annie""",Parent,"Lee, Jr.",1\n');
  const { families } = lib.readFamilyRows(rows, TODAY);
  assert.equal(families[0].familyName, "Lee, Jr.");
  assert.equal(families[0].adults[0].name, 'Ann "Annie" Lee, Jr.');
});

test("problems name the spreadsheet row", () => {
  const { families, problems } = read(
    "Diaz,Child,Ana,,,,,,2/30/2018,13",
    "Diaz,Aunt,Bea,,,,,,,",
    ",Adult,Cal,,c@x.test,,,,,",
    "Park,Adult,Dee,,dee@x.test,,,,,",
    "Park,Adult,Eve,,dee@x.test,,,,,",
  );
  assert.equal(problems[0].row, 4);
  assert.deepEqual(messages(families[0]), [
    '2: "2/30/2018" is not a birthdate. Use 3/14/2018 or 2018-03-14.',
    '2: "13" is not a grade. Use Pre-K, K or 1 to 12.',
    '3: Role "Aunt" should be Adult or Child.',
    "2: No adult in this household. Add at least one adult with an email address.",
  ]);
  assert.match(families[1].problems[0].message, /also on row 5/);
});

test("a file that is not the template says which columns are missing", () => {
  const { families, problems } = lib.readFamilyRows([["Name", "Mail"], ["A", "a@x.test"]], TODAY);
  assert.equal(families.length, 0);
  assert.match(problems[0].message, /Family name, Role, First name, Email/);
});

test("grades and birthdates as people type them", () => {
  assert.equal(lib.readGrade("Kindergarten"), "K");
  assert.equal(lib.readGrade("Grade 3rd"), "3");
  assert.equal(lib.readGrade("pre k"), "Pre-K");
  assert.equal(lib.readGrade("college"), null);
  assert.equal(lib.readBirthdate("9/2/1984", TODAY), "1984-09-02");
  assert.equal(lib.readBirthdate("1/1/2030", TODAY), null);
  assert.equal(lib.readBirthdate("43173", TODAY), "2018-03-14", "an Excel date cell");
});
