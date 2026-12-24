import type { Background, DataTable, DocString, Examples, GherkinDocument, Step } from "@cucumber/messages";
import { IdGenerator } from "@cucumber/messages";
import { AstBuilder, GherkinClassicTokenMatcher, Parser } from "@cucumber/gherkin";
import type { PlannedAttachment, PlannedStep } from "@atm/shared";
import { examplesFile, tableExamples, type ExamplesSink, type ExamplesTable } from "./examples.js";
import { markdownTable, tableToCsv } from "./markup.js";

/**
 * Gherkin to planned steps, on top of the official parser. A step keeps its keyword; what a step
 * carries below its line becomes a file of that step: a data table a CSV file, a doc string a file of
 * its type (JSON, XML and so on). `<parameters>` stay as they are written.
 */

/** Throws the exception of the parser, which knows the lines of all errors. */
export function parseGherkin(text: string): GherkinDocument {
  return new Parser(new AstBuilder(IdGenerator.incrementing()), new GherkinClassicTokenMatcher()).parse(text);
}

/** File extensions of doc string types that are not extensions themselves. */
const TYPE_EXTENSIONS: Record<string, string> = { markdown: "md", yml: "yaml", text: "txt", plain: "txt", string: "txt", javascript: "js", typescript: "ts", python: "py", shell: "sh", bash: "sh" };
/** Types written as the file extension; another type stays in the name of a text file. */
const KNOWN_EXTENSIONS = new Set(["json", "xml", "html", "md", "yaml", "csv", "txt", "sql", "js", "ts", "py", "sh", "css", "properties", "toml", "ini"]);

/** The extension of a doc string file: from its type (`"""json`), or from the content when it has none. */
export function docStringExtension(mediaType: string | undefined, content: string): string {
  const declared = mediaType?.trim().toLowerCase().split(";")[0]!.trim().split(/\s+/)[0] ?? "";
  if (declared) {
    // "application/json", "application/vnd.api+json" and "json" are the same kind of file.
    const short = declared.split("/").pop()!.split("+").pop()!;
    const extension = TYPE_EXTENSIONS[short] ?? short;
    if (KNOWN_EXTENSIONS.has(extension)) {
      return extension;
    }
    const safe = short.replace(/[^a-z0-9_-]+/g, "");
    return safe ? `${safe}.txt` : "txt";
  }
  const text = content.trim();
  if (/^[[{]/.test(text)) {
    try {
      JSON.parse(text);
      return "json";
    } catch {
      return "txt";
    }
  }
  return /^<\?xml\s/.test(text) ? "xml" : "txt";
}

const rowsOf = (table: DataTable): string[][] => table.rows.map((row) => row.cells.map((cell) => cell.value));

/** Keyword and text as one line; the bullet `*` is not a word, so it is left out. */
function stepLine(step: Step): string {
  return `${step.keyword.trim() === "*" ? "" : step.keyword}${step.text}`.trim();
}

function docStringFile(docString: DocString, name: string): PlannedAttachment[] {
  return docString.content.trim() ? [{ sourceId: null, fileName: `${name}.${docStringExtension(docString.mediaType, docString.content)}`, content: docString.content }] : [];
}

/** `prefix` names the files (`step-1.json`), so it must differ between the step lists of one case. */
export function gherkinSteps(steps: readonly Step[], prefix = "step"): PlannedStep[] {
  return steps.map((step, index) => {
    const name = `${prefix}-${index + 1}`;
    const attachments = [
      ...(step.dataTable ? [{ sourceId: null, fileName: `${name}-table-1.csv`, content: tableToCsv({ header: null, rows: rowsOf(step.dataTable) }) }] : []),
      ...(step.docString ? docStringFile(step.docString, name) : []),
    ];
    return {
      type: "step",
      body: stepLine(step) || (attachments.length > 0 ? "See attachment" : ""),
      attachments,
      data: null,
      dataAttachments: [],
      expected: null,
      expectedAttachments: [],
    };
  });
}

function examplesTable(examples: Examples): ExamplesTable | null {
  return examples.tableHeader && examples.tableBody.length > 0
    ? { header: examples.tableHeader.cells.map((cell) => cell.value), rows: examples.tableBody.map((row) => row.cells.map((cell) => cell.value)) }
    : null;
}

/** Tables of Examples as the options say: examples of the case, or a step with the table as a file. */
export function gherkinExamples(list: readonly Examples[], sink: ExamplesSink): PlannedStep[] {
  const steps: PlannedStep[] = [];
  for (const examples of list) {
    const table = examplesTable(examples);
    if (!table) {
      continue;
    }
    if (sink.mode === "examples") {
      sink.examples.push(...tableExamples(table));
      continue;
    }
    steps.push({
      type: "step",
      body: `${examples.keyword}: ${examples.name}`.trim(),
      attachments: [examplesFile({ header: table.header.map(escapeCell), rows: table.rows.map((row) => row.map(escapeCell)) }, steps.length)],
      data: null,
      dataAttachments: [],
      expected: null,
      expectedAttachments: [],
    });
  }
  return steps;
}

const escapeCell = (value: string) => value.replace(/\|/g, "\\|").replace(/\n/g, "<br>");

/** A fence longer than any run of backticks in the content. */
function fenced(content: string, language: string): string {
  const longest = Math.max(2, ...[...content.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${content}\n${fence}`;
}

/** A background as Markdown, for the precondition: tables and doc strings stay under their step. */
export function backgroundMarkdown(background: Background): string {
  const lines = background.steps.map((step) => {
    const blocks: string[] = [];
    if (step.dataTable) {
      const [header = [], ...rows] = rowsOf(step.dataTable).map((row) => row.map(escapeCell));
      blocks.push(markdownTable(header, rows));
    }
    if (step.docString?.content.trim()) {
      blocks.push(fenced(step.docString.content, docStringExtension(step.docString.mediaType, step.docString.content).split(".")[0]!));
    }
    const indented = blocks.map((block) => `\n\n${block.replace(/^(?=.)/gm, "  ")}`).join("");
    return `- ${stepLine(step)}${indented}${blocks.length > 0 ? "\n" : ""}`;
  });
  return [background.name.trim(), lines.join("\n").trimEnd()].filter(Boolean).join("\n\n");
}

/** A line of the text that is not a step, such as `Scenario: Log out`, kept as a step without files. */
const line = (body: string): PlannedStep => ({ type: "step", body, attachments: [], data: null, dataAttachments: [], expected: null, expectedAttachments: [] });

function heading(node: { keyword: string; name: string; tags?: readonly { name: string }[] }): PlannedStep[] {
  const tags = (node.tags ?? []).map((tag) => tag.name).join(" ");
  return [...(tags ? [line(tags)] : []), line(`${node.keyword}: ${node.name}`.trim())];
}

/**
 * Steps of one scenario kept as text, the way test management tools store Cucumber tests: often
 * without the `Feature:` and `Scenario:` lines. Null when the text is not Gherkin the parser accepts,
 * or when parts of it would be lost: the caller then keeps the text line by line.
 */
export function gherkinTextSteps(text: string, sink: ExamplesSink): PlannedStep[] | null {
  const body = text.replace(/\r\n?/g, "\n");
  // The missing lines are added; the ones written in the text stay in the scenario as steps.
  const readings = [
    { source: `Feature:\nScenario Outline:\n${body}`, ownScenario: false, ownFeature: false },
    { source: `Feature:\n${body}`, ownScenario: true, ownFeature: false },
    { source: body, ownScenario: true, ownFeature: true },
  ];
  for (const { source, ownScenario, ownFeature } of readings) {
    let feature: GherkinDocument["feature"];
    try {
      feature = parseGherkin(source).feature;
    } catch {
      continue;
    }
    const scenarios = (feature?.children ?? []).flatMap((child) => child.scenario ?? []);
    const [scenario] = scenarios;
    if (!feature || !scenario || scenarios.length > 1 || scenario.steps.length === 0 || feature.children.some((child) => child.rule)) {
      continue;
    }
    const background = feature.children.find((child) => child.background)?.background;
    // The parser reads lines it does not know as descriptions; they and the tags of Examples have no place in steps.
    const lost = [feature.description, background?.description ?? "", scenario.description, ...scenario.examples.map((examples) => examples.description + examples.tags.map((tag) => tag.name).join(""))];
    if (lost.some((part) => part.trim())) {
      continue;
    }
    return [
      ...(ownFeature ? heading(feature) : []),
      ...(background ? [...heading(background), ...gherkinSteps(background.steps, "background")] : []),
      ...(ownScenario ? heading(scenario) : []),
      ...gherkinSteps(scenario.steps),
      ...gherkinExamples(scenario.examples, sink),
    ];
  }
  return null;
}
