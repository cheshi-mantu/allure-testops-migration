import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compile } from "@cucumber/gherkin";
import { IdGenerator, type GherkinDocument, type Scenario } from "@cucumber/messages";
import { describe, expect, it } from "vitest";
import { parseGherkin } from "../convert/gherkin.js";
import { outlineRows, rowText } from "./outline.js";

const SAMPLES = fileURLToPath(new URL("../../../../dev/gherkin-samples", import.meta.url));

const outlineOf = (text: string) => parseGherkin(`Feature: F\n${text}`).feature!.children[0]!.scenario!;
const rowsOf = (text: string) => {
  const scenario = outlineOf(text);
  return outlineRows(scenario, scenario.name);
};
const scenariosOf = (document: GherkinDocument): Scenario[] => (document.feature?.children ?? []).flatMap((child) => [child.scenario, ...(child.rule?.children ?? []).map((inner) => inner.scenario)]).filter((scenario) => scenario !== undefined);

describe("rows of an outline", () => {
  it("get the values Cucumber runs them with, in every sample", async () => {
    const files = (await readdir(SAMPLES, { recursive: true })).filter((file) => /\.feature$/i.test(file));
    let compared = 0;
    for (const file of files) {
      let document: GherkinDocument;
      try {
        document = parseGherkin((await readFile(join(SAMPLES, file))).toString("utf8").replace(/^\uFEFF/, ""));
      } catch {
        continue;
      }
      const pickles = compile(document, file, IdGenerator.uuid());
      const steps = new Map(scenariosOf(document).map((scenario) => [scenario.id, outlineRows(scenario, scenario.name)]));
      for (const [id, rows] of steps) {
        const expected = pickles.filter((pickle) => pickle.astNodeIds[0] === id && pickle.astNodeIds.length > 1);
        expect(rows, file).toHaveLength(expected.length);
        rows.forEach((row, index) => {
          const pickle = expected[index]!;
          expect(row.name === pickle.name || row.name.startsWith(`${pickle.name} [`), `${row.name} | ${pickle.name}`).toBe(true);
          const own = pickle.steps.slice(pickle.steps.length - row.scenario.steps.length);
          expect(row.scenario.steps.map((step) => [step.text, step.docString?.content, step.dataTable?.rows.map((line) => line.cells.map((cell) => cell.value))])).toEqual(
            own.map((step) => [step.text, step.argument?.docString?.content, step.argument?.dataTable?.rows.map((line) => line.cells.map((cell) => cell.value))]),
          );
          compared += 1;
        });
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  it("have names of their own", () => {
    const table = "\n    Examples:\n      | user | role  |\n      | jane | admin |\n      | john | guest |\n";
    expect(rowsOf(`  Scenario Outline: Log in as <user>\n    Given a${table}`).map((row) => row.name)).toEqual(["Log in as jane", "Log in as john"]);
    expect(rowsOf(`  Scenario Outline: Log in\n    Given a${table}`).map((row) => row.name)).toEqual(["Log in [user: jane, role: admin]", "Log in [user: john, role: guest]"]);
    const repeated = rowsOf("  Scenario Outline: Log in as <user>\n    Given a\n    Examples:\n      | user | role  |\n      | jane | admin |\n      | jane | guest |\n");
    expect(repeated.map((row) => row.name)).toEqual(["Log in as jane [role: admin]", "Log in as jane [role: guest]"]);
  });

  it("keep their ids when rows and columns move", () => {
    const [jane, john] = rowsOf("  Scenario Outline: A\n    Given a\n    Examples:\n      | user | role  |\n      | jane | admin |\n      | john | guest |\n");
    const moved = rowsOf("  Scenario Outline: A\n    Given a\n    Examples:\n      | role  | user |\n      | guest | john |\n      | guest | JANE |\n      | admin | jane |\n");
    expect(moved.map((row) => row.row.id)).toEqual([john!.row.id, expect.not.stringMatching(jane!.row.id), jane!.row.id]);
    expect(rowText(jane!.row)).toBe("user: jane, role: admin");
  });

  it("do not exist without a table", () => {
    expect(rowsOf("  Scenario Outline: A\n    Given a <b>\n")).toEqual([]);
    expect(rowsOf("  Scenario Outline: A\n    Given a <b>\n    Examples:\n      | b |\n")).toEqual([]);
  });

  it("do not fill a value a second time", () => {
    expect(rowsOf("  Scenario Outline: <a> and <b>\n    Given x\n    Examples:\n      | a   | b |\n      | <b> | 1 |\n")[0]!.name).toBe("<b> and 1");
  });
});
