import { createHash } from "node:crypto";
import type { Examples, Scenario } from "@cucumber/messages";

/** One row of an Examples table, for an outline that becomes a test case per row. */
export interface OutlineRow {
  /** Name of the outline, with its `<parameters>`. */
  outline: string;
  /** The table of the row: its name, description and tags belong to the case. */
  table: Examples;
  values: { name: string; value: string }[];
  /** Made of the values, not of the position: adding, moving or sorting rows changes no other case. */
  id: string;
  line: number;
}

/** Longest value of a parameter in the name of a test case. */
const NAME_VALUE = 40;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const listed = (values: OutlineRow["values"], limit = Infinity) =>
  values.map(({ name, value }) => `${oneLine(name)}: ${oneLine(value).length > limit ? `${oneLine(value).slice(0, limit)}...` : oneLine(value)}`).join(", ");

/** "amount: 1, state: open" */
export const rowText = (row: OutlineRow) => listed(row.values);

/** Puts the values of a row in place of `<parameters>`, the way Cucumber does before it runs the row. */
function filler(values: OutlineRow["values"]): (text: string) => string {
  const byName = new Map(values.map(({ name, value }) => [`<${name}>`, value]));
  if (byName.size === 0) {
    return (text) => text;
  }
  const names = [...byName.keys()].sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(names.join("|"), "g");
  return (text) => text.replace(pattern, (name) => byName.get(name)!);
}

function filled(scenario: Scenario, fill: (text: string) => string): Scenario {
  return {
    ...scenario,
    description: fill(scenario.description),
    examples: [],
    steps: scenario.steps.map((step) => ({
      ...step,
      text: fill(step.text),
      ...(step.docString ? { docString: { ...step.docString, content: fill(step.docString.content), ...(step.docString.mediaType ? { mediaType: fill(step.docString.mediaType) } : {}) } } : {}),
      ...(step.dataTable ? { dataTable: { ...step.dataTable, rows: step.dataTable.rows.map((row) => ({ ...row, cells: row.cells.map((cell) => ({ ...cell, value: fill(cell.value) })) })) } } : {}),
    })),
  };
}

/**
 * The outline as one scenario per row of its Examples, with the values in the name, the steps, their
 * tables and doc strings. Rows whose names come out equal get their other parameters in the name.
 * Empty for a scenario without rows.
 */
export function outlineRows(scenario: Scenario, name: string): { scenario: Scenario; name: string; row: OutlineRow }[] {
  const rows = scenario.examples.flatMap((table) =>
    table.tableBody.map((line): OutlineRow => {
      const values = (table.tableHeader?.cells ?? []).map((cell, index) => ({ name: cell.value, value: line.cells[index]?.value ?? "" }));
      const sorted = values.map((entry) => [entry.name, entry.value]).sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0));
      return { outline: name, table, values, id: createHash("sha1").update(JSON.stringify(sorted)).digest("hex").slice(0, 8), line: line.location.line };
    }),
  );
  const names = rows.map((row) => filler(row.values)(name));
  const repeated = new Set(names).size < names.length;
  return rows.map((row, index) => {
    const others = row.values.filter((entry) => !name.includes(`<${entry.name}>`));
    return { scenario: filled(scenario, filler(row.values)), name: repeated && others.length > 0 ? `${names[index]} [${listed(others, NAME_VALUE)}]` : names[index]!, row };
  });
}
