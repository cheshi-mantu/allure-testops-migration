import { createHash } from "node:crypto";
import type { Background, Feature, Rule, Scenario } from "@cucumber/messages";
import { dialects } from "@cucumber/gherkin";
import {
  exampleText,
  mapGherkinPlace,
  mergeSuggestedMappings,
  type FieldMapping,
  type FieldTarget,
  type GherkinPlace,
  type GherkinPreview,
  type PlannedCase,
  type PlannedNote,
  type PlannedStep,
  type Profile,
  type SourceDiscovery,
  type SourceFieldInfo,
  type TextTarget,
} from "@atm/shared";
import { examplesSink } from "../convert/examples.js";
import { backgroundMarkdown, gherkinExamples, gherkinSteps, parseGherkin } from "../convert/gherkin.js";
import { note } from "../convert/notes.js";
import { migrationTag } from "../convert/transform.js";
import { levelsOf } from "../csv/discovery.js";
import { decode } from "../csv/parse.js";
import { noAssets, type SharedStepContent, type SourceAssets } from "../engine/assets.js";
import { CaseSkipped } from "../engine/errors.js";
import { KnownProblem } from "../engine/problems.js";
import type { FileStore } from "../storage/fileStore.js";
import { commonFolders, readFeatureFiles } from "./archive.js";
import { outlineRows, rowText, type OutlineRow } from "./outline.js";
import { readTag, type TagMeaning } from "./tags.js";

/**
 * Gherkin feature files as a source. A scenario is a test case; a Scenario Outline is one case with its
 * Examples, or a case per row. The folders of a case are mapped level by level, like the sections of other sources; the
 * feature and the rule have fields of their own, because folders nest differently from file to file.
 */

/** A background a scenario runs, with the number its shared step is known by. */
interface UsedBackground {
  background: Background;
  owner: "feature" | "rule";
  sharedId: number;
}

export interface GherkinCase {
  key: string;
  name: string;
  /** The scenario has no name of its own. */
  unnamed: boolean;
  file: string;
  line: number;
  /** Folders below the shared ones. */
  folders: string[];
  feature: Feature;
  featureName: string;
  rule: Rule | null;
  /** With the values of the row in place of `<parameters>`, when the case is a row of an outline. */
  scenario: Scenario;
  row: OutlineRow | null;
  backgrounds: UsedBackground[];
  /** Tags of the feature, the rule and the scenario. */
  tags: TagMeaning[];
  /** Tags of the Examples, which hold for some rows only. */
  exampleTags: TagMeaning[];
  /** Other cases carry the same Allure TestOps id, e.g. rows of one outline: they cannot all be that test case. */
  sharedAllureId: boolean;
}

export interface BrokenFile {
  file: string;
  line: number;
  message: string;
}

export interface LoadedFeatures {
  fileName: string;
  fileCount: number;
  /** Scenarios with Examples, however many cases they become. */
  outlineCount: number;
  cases: GherkinCase[];
  broken: BrokenFile[];
  sharedSteps: Map<number, SharedStepContent>;
  commonFolder: string;
  otherFiles: number;
  skippedFiles: number;
  warnings: string[];
}

/** Separates names inside keys: no name can contain it. */
const SEPARATOR = "\u0000";
const LISTED_FILES = 5;

const hash = (parts: string[]) => createHash("sha1").update(parts.map((part) => part.trim().toLowerCase()).join(SEPARATOR)).digest("hex").slice(0, 12);
const baseName = (file: string) => file.split("/").pop()!;

function listFiles(files: string[]): string {
  return `${files.slice(0, LISTED_FILES).join(", ")}${files.length > LISTED_FILES ? ` and ${files.length - LISTED_FILES} more` : ""}`;
}

/**
 * Keys that stay the same when a file is moved, renamed or gets new scenarios: made of names, not of
 * lines or paths. Only an entry that repeats the names of an earlier one is told apart by its
 * file, then by its path, then by its number.
 */
export function stableKeys(entries: { names: string[]; file: string }[]): { keys: string[]; repeated: number } {
  const used = new Set<string>();
  let repeated = 0;
  const keys = entries.map(({ names, file }) => {
    const candidates = [hash(names), hash([...names, baseName(file)]), hash([...names, file])];
    let key = candidates.find((candidate) => !used.has(candidate));
    if (key !== candidates[0]) {
      repeated += 1;
    }
    for (let number = 2; !key; number++) {
      const numbered = `${candidates[2]!}-${number}`;
      key = used.has(numbered) ? undefined : numbered;
    }
    used.add(key);
    return key;
  });
  return { keys, repeated };
}

/** First error of the parser with its line; the parser puts "(line:column): " before every message. */
function parserError(error: unknown): { line: number; message: string } {
  const first = (error as { errors?: unknown[] }).errors?.[0] ?? error;
  const line = (first as { location?: { line?: number } }).location?.line ?? 1;
  const text = first instanceof Error ? first.message : String(first);
  return { line, message: explainParserError(text.replace(/^Parser errors:\s*/, "").replace(/^\(\d+:\d+\):\s*/, "").trim()) };
}

/** The parser names its grammar tokens; people need to know what is wrong with the line. */
function explainParserError(text: string): string {
  if (/^inconsistent cell count/.test(text)) {
    return "The rows of a table have different numbers of cells.";
  }
  const language = /^Language not supported: (.*)$/.exec(text);
  if (language) {
    return `Gherkin has no language "${language[1]}"; check the "# language:" line.`;
  }
  if (/^unexpected end of file/.test(text)) {
    return text.includes("#DocStringSeparator") ? "The file ends inside a doc string: its closing quotes are missing." : "The file ends too early, for example after tags without a scenario.";
  }
  const got = /, got '([\s\S]*)'$/.exec(text)?.[1];
  if (got === undefined) {
    return text;
  }
  const tagged = !text.includes("#StepLine") && text.includes("#TagLine");
  const why = /^Background\s*:/.test(got)
    ? tagged
      ? " A Background cannot have tags."
      : " A Background must stand before the scenarios, and only once."
    : /^Feature\s*:/.test(got)
      ? " A file can hold only one feature."
      : text.includes("#FeatureLine")
        ? " Only comments and tags may stand before the Feature line."
        : "";
  return `Unexpected line "${got.length > 120 ? `${got.slice(0, 120)}...` : got}".${why}`;
}

/**
 * Lines of a description that start like a step. Gherkin reads a step above the first scenario, or
 * below "Scenario" without a colon, as description text, and says nothing.
 */
function misreadSteps(feature: Feature): boolean {
  const given = (dialects[feature.language]?.given ?? dialects.en!.given).filter((keyword) => keyword.trim() !== "*");
  const descriptions = [feature.description, ...feature.children.flatMap((child) => [child.background?.description, child.scenario?.description, child.rule?.description, ...(child.rule?.children ?? []).flatMap((inner) => [inner.background?.description, inner.scenario?.description])])];
  return descriptions.some((text) => (text ?? "").split("\n").some((line) => given.some((keyword) => line.trim().startsWith(keyword))));
}

interface Found {
  file: string;
  feature: Feature;
  featureName: string;
  rule: Rule | null;
  scenario: Scenario;
  backgrounds: Omit<UsedBackground, "sharedId">[];
}

function scenariosOf(file: string, feature: Feature): Found[] {
  // A feature without a name goes by the name of its file.
  const featureName = feature.name.trim() || baseName(file).replace(/\.feature$/i, "");
  const found: Found[] = [];
  const own = feature.children.find((child) => child.background)?.background;
  const outer = own && own.steps.length > 0 ? [{ background: own, owner: "feature" as const }] : [];
  for (const child of feature.children) {
    if (child.scenario) {
      found.push({ file, feature, featureName, rule: null, scenario: child.scenario, backgrounds: outer });
    }
    if (child.rule) {
      const inner = child.rule.children.find((entry) => entry.background)?.background;
      const backgrounds = [...outer, ...(inner && inner.steps.length > 0 ? [{ background: inner, owner: "rule" as const }] : [])];
      child.rule.children.forEach((entry) => entry.scenario && found.push({ file, feature, featureName, rule: child.rule!, scenario: entry.scenario, backgrounds }));
    }
  }
  return found;
}

const uniqueTags = (names: string[]): TagMeaning[] => [...new Set(names)].map(readTag);

export async function loadGherkin(profile: Profile, files: FileStore): Promise<LoadedFeatures> {
  const fileId = profile.gherkin.fileId;
  if (!fileId || !(await files.get(fileId))) {
    throw new KnownProblem({
      key: "no-file",
      title: fileId ? "The feature files of this profile are not in the file library any more, for example after importing the profile on another machine." : "No feature files are chosen.",
      hint: "Choose the folder with the feature files, or a ZIP archive from the library, on the Feature files step.",
      fix: { step: "file" },
    });
  }
  const { info, data } = await files.read(fileId);
  const archive = readFeatureFiles(info.name, data, profile.gherkin.skipFolders);
  if (archive.files.length === 0) {
    throw new KnownProblem({
      key: "no-feature-files",
      title: `"${info.name}" has no .feature files to read.`,
      hint: archive.skippedFiles > 0 ? `${archive.skippedFiles} feature file(s) are in folders the settings skip. Change "Folders to skip" on the Feature files step.` : "Choose the folder that holds the .feature files, with its subfolders, on the Feature files step.",
      fix: { step: "file" },
    });
  }

  const common = commonFolders(archive.files.map((file) => file.path));
  const found: Found[] = [];
  const broken: BrokenFile[] = [];
  const guessed: string[] = [];
  const misread: string[] = [];
  const empty: string[] = [];
  for (const file of archive.files) {
    const text = decode(file.data, "auto");
    if (text.warning) {
      guessed.push(file.path);
    }
    try {
      const feature = parseGherkin(text.text).feature;
      const scenarios = feature ? scenariosOf(file.path, feature) : [];
      if (scenarios.length === 0) {
        empty.push(file.path);
      }
      if (feature && misreadSteps(feature)) {
        misread.push(file.path);
      }
      found.push(...scenarios);
    } catch (error) {
      broken.push({ file: file.path, ...parserError(error) });
    }
  }

  // Backgrounds as shared steps: one per background, whatever number of scenarios runs it.
  const backgrounds = new Map<Background, { names: string[]; file: string; title: string }>();
  for (const entry of found) {
    for (const { background, owner } of entry.backgrounds) {
      const names = owner === "rule" ? [entry.featureName, entry.rule!.name] : [entry.featureName];
      backgrounds.set(background, { names: ["background", ...names], file: entry.file, title: `Background: ${names.filter((name) => name.trim()).join(" / ")}` });
    }
  }
  const sharedKeys = stableKeys([...backgrounds.values()]).keys;
  const sharedIds = new Map([...backgrounds.keys()].map((background, index) => [background, index + 1]));
  const sharedSteps = new Map(
    [...backgrounds].map(([background, { title }], index): [number, SharedStepContent] => [
      index + 1,
      // The key keeps backgrounds of features with the same name apart, and finds the shared step on a rerun.
      { id: index + 1, title, name: `${title} [${sharedKeys[index]}]`, steps: gherkinSteps(background.steps) },
    ]),
  );

  // Scenarios without a name are counted per feature and rule: a line number would change with every edit.
  const unnamed = new Map<string, number>();
  const named = found.map((entry) => {
    const name = entry.scenario.name.trim();
    if (name) {
      return { ...entry, name, unnamed: false };
    }
    const place = [entry.file, entry.rule?.id ?? ""].join(SEPARATOR);
    const number = (unnamed.get(place) ?? 0) + 1;
    unnamed.set(place, number);
    return { ...entry, name: `${entry.featureName}: scenario without a name${number > 1 ? ` ${number}` : ""}`, unnamed: true };
  });
  // An outline without rows stays one case: there is nothing to split.
  const split = named.flatMap((entry): (Found & { name: string; unnamed: boolean; row: OutlineRow | null })[] => {
    const rows = profile.gherkin.outlines === "rows" ? outlineRows(entry.scenario, entry.name) : [];
    return rows.length > 0 ? rows.map((row) => ({ ...entry, ...row })) : [{ ...entry, row: null }];
  });
  const { keys, repeated } = stableKeys(split.map(({ row, ...entry }) => ({ names: [entry.featureName, entry.rule?.name ?? "", ...(row ? [row.outline, row.id] : [entry.name])], file: entry.file })));
  const cases = split.map((entry, index): GherkinCase => ({
    key: keys[index]!,
    name: entry.name,
    unnamed: entry.unnamed,
    file: entry.file,
    line: entry.row?.line ?? entry.scenario.location.line,
    folders: entry.file.split("/").slice(common.length, -1),
    feature: entry.feature,
    featureName: entry.featureName,
    rule: entry.rule,
    scenario: entry.scenario,
    row: entry.row,
    backgrounds: entry.backgrounds.map((used) => ({ ...used, sharedId: sharedIds.get(used.background)! })),
    tags: uniqueTags([...entry.feature.tags, ...(entry.rule?.tags ?? []), ...entry.scenario.tags, ...(entry.row?.table.tags ?? [])].map((tag) => tag.name)),
    exampleTags: uniqueTags(entry.scenario.examples.flatMap((examples) => examples.tags.map((tag) => tag.name))),
    sharedAllureId: false,
  }));
  const byAllureId = new Map<string, GherkinCase[]>();
  for (const testCase of cases) {
    const id = testCase.tags.find((tag) => tag.kind === "allureId");
    if (id) {
      byAllureId.set(id.value, [...(byAllureId.get(id.value) ?? []), testCase]);
    }
  }
  [...byAllureId.values()].filter((same) => same.length > 1).flat().forEach((testCase) => (testCase.sharedAllureId = true));

  const warnings: string[] = [];
  if (broken.length > 0) {
    warnings.push(`${broken.length} file(s) are not valid Gherkin and cannot be imported: ${listFiles(broken.map((file) => `${file.file} (line ${file.line})`))}.`);
  }
  if (guessed.length > 0) {
    warnings.push(`${guessed.length} file(s) are not UTF-8, the encoding of feature files; they were read as Windows-1252. If characters look wrong, save them as UTF-8: ${listFiles(guessed)}.`);
  }
  if (misread.length > 0) {
    warnings.push(`${misread.length} file(s) have steps that Gherkin reads as description text: steps above the first scenario, or below "Scenario" without a colon. Check ${listFiles(misread)}.`);
  }
  if (empty.length > 0) {
    warnings.push(`${empty.length} file(s) have no scenarios: ${listFiles(empty)}.`);
  }
  if (repeated > 0) {
    warnings.push(`${repeated} scenario(s) have the same feature, rule and scenario name${profile.gherkin.outlines === "rows" ? ", or the same row of Examples," : ""} as another one. They are told apart by their file and order, so give them different names if you plan to run the migration again.`);
  }
  return { fileName: info.name, fileCount: archive.files.length, outlineCount: found.filter((entry) => entry.scenario.examples.length > 0).length, cases, broken, sharedSteps, commonFolder: common.join("/"), otherFiles: archive.otherFiles, skippedFiles: archive.skippedFiles, warnings };
}

// ---------------------------------------------------------------- fields

const FIELD = {
  steps: "gherkin:steps",
  description: "gherkin:description",
  featureDescription: "gherkin:featureDescription",
  ruleDescription: "gherkin:ruleDescription",
  examplesText: "gherkin:examplesText",
  tags: "gherkin:tags",
  exampleTags: "gherkin:exampleTags",
  allureId: "gherkin:allureId",
  file: "gherkin:file",
} as const;
const LINK = "gherkin:link:";
const LABEL = "gherkin:label:";
const KEY = "gherkin:key:";

/** Allure labels that describe the run of a test, not the test case. */
const TECHNICAL_LABELS = new Set(["package", "testclass", "testmethod", "host", "thread", "framework", "language"]);
/** More different values than this are not worth a table of values. */
const MAX_OPTIONS = 200;

interface Value {
  /** What the field holds. */
  value: string;
  /** Name of a link, when the tag gives one. */
  name?: string | null;
  /** The whole tag, written when the field goes to the tags. */
  tag?: string;
}

/** Description text of the file without the indentation of its lines. */
function dedent(text: string): string {
  const lines = text.replace(/\t/g, "  ").split("\n");
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  return Number.isFinite(indent) ? lines.map((line) => line.slice(indent).trimEnd()).join("\n").trim() : "";
}

function examplesText({ scenario, row }: GherkinCase): string {
  return (row ? [row.table] : scenario.examples)
    .map((examples) => ({ name: examples.name.trim(), text: dedent(examples.description) }))
    .filter((examples) => examples.name || examples.text)
    .map((examples) => [examples.name ? `**${examples.name}**` : "", examples.text].filter(Boolean).join("\n\n"))
    .join("\n\n");
}

/** Values of every field of a case; the steps are converted by the transform. */
function valuesOf(testCase: GherkinCase): Map<string, Value[]> {
  const values = new Map<string, Value[]>();
  const add = (field: string, value: Value) => {
    if (value.value.trim()) {
      values.set(field, [...(values.get(field) ?? []), value]);
    }
  };
  add(FIELD.description, { value: dedent(testCase.scenario.description) });
  add(FIELD.examplesText, { value: examplesText(testCase) });
  add(FIELD.ruleDescription, { value: dedent(testCase.rule?.description ?? "") });
  add(FIELD.featureDescription, { value: dedent(testCase.feature.description) });
  const addTag = (tag: TagMeaning, plainField: string) => {
    switch (tag.kind) {
      case "tag":
        add(plainField, { value: tag.tag });
        break;
      case "allureId":
        add(FIELD.allureId, { value: tag.value, tag: tag.tag });
        break;
      case "label":
        add(`${LABEL}${tag.name}`, { value: tag.value });
        break;
      case "link":
        add(`${LINK}${tag.type}`, { value: tag.value, name: tag.name, tag: tag.tag });
        break;
      case "key":
        add(`${KEY}${tag.name}`, { value: tag.value, tag: tag.tag });
        break;
    }
  };
  testCase.tags.forEach((tag) => addTag(tag, FIELD.tags));
  testCase.exampleTags.forEach((tag) => addTag(tag, FIELD.exampleTags));
  add(FIELD.file, { value: testCase.file });
  return values;
}

const isUrl = (value: string) => /^https?:\/\/\S+$/i.test(value);

function definition(field: string, values: Value[]): Pick<SourceFieldInfo, "label" | "kind" | "suggestedTarget"> {
  const words = (name: string) => {
    const text = name.replace(/([\p{Ll}])(\p{Lu})/gu, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  const custom = (name: string): FieldTarget => ({ kind: "customField", name });
  switch (field) {
    case FIELD.description:
      return { label: "Scenario description", kind: "text", suggestedTarget: { kind: "description", heading: "" } };
    case FIELD.examplesText:
      return { label: "Names and descriptions of Examples", kind: "text", suggestedTarget: { kind: "description", heading: "Examples" } };
    case FIELD.ruleDescription:
      return { label: "Rule description", kind: "text", suggestedTarget: { kind: "description", heading: "Rule" } };
    case FIELD.featureDescription:
      return { label: "Feature description", kind: "text", suggestedTarget: { kind: "description", heading: "Feature" } };
    case FIELD.tags:
      return { label: "Tags", kind: "multiselect", suggestedTarget: { kind: "tag" } };
    case FIELD.exampleTags:
      return { label: "Tags of Examples", kind: "multiselect", suggestedTarget: { kind: "tag" } };
    case FIELD.allureId:
      return { label: "Allure TestOps id", kind: "string", suggestedTarget: { kind: "allureId" } };
    // The Folders step maps the folders, the feature and the rule.
    case FIELD.file:
      return { label: "File", kind: "string", suggestedTarget: { kind: "ignore" } };
    default:
      break;
  }
  if (field.startsWith(LINK)) {
    const type = field.slice(LINK.length);
    const urls = values.every((entry) => isUrl(entry.value));
    return {
      label: type === "issue" ? "Issues" : type === "tms" ? "Test management links" : "Links",
      kind: "string",
      suggestedTarget: urls || type === "link" ? { kind: "link" } : type === "issue" ? { kind: "issue", integrationId: null } : { kind: "tag" },
    };
  }
  if (field.startsWith(LABEL)) {
    const name = field.slice(LABEL.length);
    const known: Record<string, FieldTarget> = { owner: { kind: "owner" }, layer: { kind: "layer" }, tag: { kind: "tag" } };
    return { label: words(name), kind: name.toLowerCase() === "owner" ? "user" : "dropdown", suggestedTarget: known[name.toLowerCase()] ?? (TECHNICAL_LABELS.has(name.toLowerCase()) ? { kind: "ignore" } : custom(words(name))) };
  }
  // `@key:value` of an unknown tool stays the tag it is, unless the user knows better.
  return { label: `Tag ${field.slice(KEY.length)}`, kind: "dropdown", suggestedTarget: { kind: "tag" } };
}

const FIXED_ORDER: string[] = [FIELD.steps, FIELD.description, FIELD.examplesText, FIELD.ruleDescription, FIELD.featureDescription, FIELD.tags, FIELD.exampleTags, FIELD.allureId];

/** Everything the scenarios carry, as mappable fields with counts and examples. */
export function gherkinFields(cases: GherkinCase[]): SourceFieldInfo[] {
  const byField = new Map<string, { filled: number; values: Value[] }>();
  for (const testCase of cases) {
    for (const [field, values] of valuesOf(testCase)) {
      const entry = byField.get(field) ?? { filled: 0, values: [] };
      entry.filled += 1;
      entry.values.push(...values);
      byField.set(field, entry);
    }
  }
  const rank = (field: string) => (FIXED_ORDER.includes(field) ? FIXED_ORDER.indexOf(field) : field === FIELD.file ? 1000 : 100);
  const withSteps = cases.filter((testCase) => testCase.scenario.steps.length > 0);
  const first = withSteps[0]?.scenario.steps[0];
  const steps: SourceFieldInfo = {
    systemName: FIELD.steps,
    label: "Steps",
    kind: "steps",
    system: true,
    options: null,
    filledCount: withSteps.length,
    examples: first ? [exampleText(`${first.keyword}${first.text}`)] : [],
    suggestedTarget: { kind: "scenario" },
  };
  const others = [...byField].map(([field, { filled, values }]): SourceFieldInfo => {
    const info = definition(field, values);
    const counts = new Map<string, number>();
    values.forEach(({ value }) => counts.set(value, (counts.get(value) ?? 0) + 1));
    const closed = ["dropdown", "multiselect", "user"].includes(info.kind) && counts.size <= MAX_OPTIONS;
    return {
      systemName: field,
      ...info,
      system: true,
      options: closed ? [...counts].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ id: value, label: value, count })) : null,
      filledCount: filled,
      examples: closed ? [] : [...new Set(values.map(({ value }) => exampleText(value)))].slice(0, 3),
    };
  });
  return [steps, ...others].sort((a, b) => rank(a.systemName) - rank(b.systemName) || (a.systemName < b.systemName ? -1 : a.systemName > b.systemName ? 1 : 0));
}

// ---------------------------------------------------------------- transform

/** Values of a mapped field after its value mapping, with what they carry besides the value. */
function mapped(values: Map<string, Value[]>, mapping: FieldMapping): Value[] {
  const result: Value[] = [];
  for (const entry of values.get(mapping.source) ?? []) {
    const renamed = Object.hasOwn(mapping.values, entry.value);
    const parts = renamed ? [mapping.values[entry.value] ?? ""] : mapping.separator ? entry.value.split(mapping.separator) : [entry.value];
    for (const part of parts) {
      const value = part.trim();
      if (value && !result.some((other) => other.value === value && other.name === entry.name)) {
        // A renamed or split value no longer is the tag of the file.
        result.push({ value, name: entry.name, ...(entry.tag && !renamed && parts.length === 1 ? { tag: entry.tag } : {}) });
      }
    }
  }
  return result;
}

/** The migration tag of a case: a tag mapped to the case id, or the key made of its names. */
export function caseKeys(cases: GherkinCase[], profile: Profile): string[] {
  const mapping = profile.fields.find((entry) => entry.target.kind === "sourceId");
  const used = new Map<string, number>();
  return cases.map((testCase) => {
    const own = mapping && mapped(valuesOf(testCase), mapping)[0]?.value;
    // The tag stands above the outline, so its rows are told apart by their values.
    const base = own ? (testCase.row ? `${own}-${testCase.row.id}` : own) : testCase.key;
    const count = (used.get(base.toLowerCase()) ?? 0) + 1;
    used.set(base.toLowerCase(), count);
    return count === 1 ? base : `${base}-${count}`;
  });
}

/** "web/login.feature:12": how the log, the problems and the preview name a scenario. */
export const gherkinLabel = (entry: { file: string; line: number }) => `${entry.file}:${entry.line}`;

/** Issue key of an address such as https://jira.example.com/browse/UI-1, or the value itself. */
const issueKey = (value: string) => (isUrl(value) ? (value.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop() ?? value) : value);

/**
 * Turns a scenario into the Allure TestOps case the migration will write. Pure: the same function
 * backs the preview, the dry run and the migration.
 */
export function transformGherkinCase(testCase: GherkinCase, key: string, profile: Profile): { planned: PlannedCase; linkedCaseIds: string[] } {
  const options = profile.options;
  const notes: PlannedNote[] = [];
  const planned: PlannedCase = {
    sourceId: key,
    sourceUrl: null,
    name: testCase.name,
    description: "",
    precondition: "",
    expectedResult: "",
    tags: [migrationTag(options.migrationTagPrefix, key)],
    customFields: {},
    layer: null,
    status: null,
    owner: null,
    members: [],
    links: [],
    issues: [],
    comments: [],
    attachments: [],
    scenario: [],
    notes,
  };
  if (options.additionalTag.trim()) {
    planned.tags.push(options.additionalTag.trim());
  }
  const addCustomField = (name: string, values: string[]) => {
    if (values.length > 0) {
      planned.customFields[name] = [...new Set([...(planned.customFields[name] ?? []), ...values])];
    }
  };
  const values = valuesOf(testCase);
  // `@allure.label.feature:Checkout` names the feature instead of the Feature line, and a story label the rule.
  const tagged = new Set(
    profile.fields.flatMap((mapping) =>
      mapping.target.kind === "customField" && [LABEL, KEY].some((prefix) => mapping.source.startsWith(prefix)) && mapped(values, mapping).length > 0 ? [mapping.target.name] : [],
    ),
  );
  const unlessTagged = (field: string | null) => (field && tagged.has(field) ? null : field);
  const names = { featureField: unlessTagged(profile.gherkin.featureField), ruleField: unlessTagged(profile.gherkin.ruleField) };
  for (const [field, list] of mapGherkinPlace(placeOf(testCase), profile.structure, names)) {
    addCustomField(field, list);
  }
  if (testCase.unnamed) {
    notes.push({
      code: "gherkin-no-name",
      text: `The scenario has no name; it is migrated as "${testCase.name}".`,
      summary: "Some scenarios have no name; they are named after their feature.",
      hint: "Give the scenarios names in the feature files. Without a name a rerun finds them by their order in the file.",
      fix: { step: "file" },
    });
  }

  const texts: Record<TextTarget, string[]> = { description: [], precondition: [], expectedResult: [] };
  const sink = examplesSink(options.gherkinExamples);
  for (const mapping of profile.fields) {
    const target = mapping.target;
    const entries = mapped(values, mapping);
    const plain = entries.map((entry) => entry.value);
    const label = mapping.source.replace(/^gherkin:(?:label:|key:|link:)?/, "");
    switch (target.kind) {
      case "scenario": {
        if (mapping.source !== FIELD.steps) {
          break;
        }
        const steps: PlannedStep[] = [];
        for (const { background, owner, sharedId } of testCase.backgrounds) {
          if (profile.gherkin.background === "steps") {
            steps.push(...gherkinSteps(background.steps, owner === "rule" ? "rule-background" : "background"));
          } else if (profile.gherkin.background === "shared") {
            steps.push({ type: "shared", sourceId: sharedId, name: owner === "rule" ? `Background: ${testCase.featureName} / ${testCase.rule!.name}` : `Background: ${testCase.featureName}` });
          }
        }
        planned.scenario = [...steps, ...gherkinSteps(testCase.scenario.steps), ...gherkinExamples(testCase.scenario.examples, sink)];
        if (profile.gherkin.background === "precondition") {
          texts.precondition.push(...testCase.backgrounds.map(({ background }) => backgroundMarkdown(background)));
        }
        break;
      }
      case "customField":
        addCustomField(target.name, plain);
        break;
      case "tag":
        planned.tags.push(...entries.map((entry) => entry.tag ?? entry.value));
        break;
      case "layer":
        planned.layer ??= plain[0] ?? null;
        break;
      case "status":
        planned.status ??= plain[0] ?? null;
        break;
      case "owner":
        planned.owner ??= plain[0] ?? null;
        break;
      case "role":
        if (target.role) {
          planned.members.push(...plain.map((name) => ({ name, role: target.role })));
        } else if (plain.length > 0) {
          notes.push({
            code: "role-not-chosen",
            text: `Members from ${label} are skipped: no Allure TestOps role is chosen.`,
            summary: `Members from ${label} are skipped: no Allure TestOps role is chosen.`,
            hint: "Choose the role, e.g. Reviewer, for this field. Roles are defined in Allure TestOps (Administration, Roles).",
            fix: { step: "fields", field: mapping.source },
          });
        }
        break;
      case "link":
        for (const entry of entries) {
          if (isUrl(entry.value)) {
            planned.links.push({ name: entry.name?.trim() || entry.value, url: entry.value });
          } else {
            notes.push(note.linkNotUrl(entry.value, mapping.source, label));
          }
        }
        break;
      case "issue":
        planned.issues.push(...plain.map((value) => ({ key: issueKey(value), integrationId: target.integrationId })));
        if (target.integrationId === null && plain.length > 0) {
          notes.push(note.issueWithoutIntegration(mapping.source, label));
        }
        break;
      case "allureId": {
        const id = Number(plain[0]);
        if (Number.isInteger(id) && id > 0) {
          if (testCase.sharedAllureId) {
            notes.push({
              code: "gherkin-shared-allure-id",
              text: `The Allure TestOps id ${id} is on several test cases, so it is not used: they cannot all be the same test case.`,
              summary: "Some Allure TestOps ids are on several test cases, so they are not used. These test cases are found by the migration tag.",
              hint: "Give every scenario its own id. A tag of a feature or a rule applies to all its scenarios, and a tag of a Scenario Outline to all its rows.",
              fix: { step: "file" },
            });
          } else {
            planned.allureId ??= id;
          }
        }
        break;
      }
      case "description":
      case "precondition":
      case "expectedResult":
        if (plain.length > 0) {
          const text = plain.join(mapping.source.startsWith(LABEL) || mapping.source.startsWith(KEY) ? ", " : "\n\n");
          texts[target.kind].push(target.heading ? `### ${target.heading}\n\n${text}` : text);
        }
        break;
      case "comment":
        planned.comments.push(...plain);
        break;
      default:
        break;
    }
  }
  planned.description = [...texts.description, locationMarkdown(testCase)].join("\n\n");
  planned.precondition = texts.precondition.join("\n\n");
  planned.expectedResult = texts.expectedResult.join("\n\n");
  if (sink.examples.length > 0) {
    planned.examples = sink.examples;
  }
  return { planned, linkedCaseIds: [] };
}

/** Text as a code span: `<parameters>` and other markup in names stay as written. */
function codeSpan(text: string): string {
  const fence = "`".repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const padding = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${padding}${text}${padding}${fence}`;
}

/**
 * Where the scenario comes from, the last part of every description: the whole path of the file, with
 * the folders all files share, and the place inside the file. No line number: it changes with every
 * edit of the file.
 */
function locationMarkdown(testCase: GherkinCase): string {
  const { feature, rule } = placeOf(testCase);
  const { row } = testCase;
  const parts = [
    ["File", testCase.file],
    ["Feature", feature],
    ["Rule", rule],
    ...(row
      ? [["Scenario Outline", row.outline], ["Examples", row.table.name.trim()], ["Row", rowText(row)]]
      : [[testCase.scenario.examples.length > 0 ? "Scenario Outline" : "Scenario", testCase.name]]),
  ];
  return `### Location\n\n${parts.filter(([, name]) => name).map(([part, name]) => `- ${part}: ${codeSpan(name!)}`).join("\n")}`;
}

const placeOf = (testCase: GherkinCase): GherkinPlace => ({ folders: testCase.folders, feature: testCase.featureName, rule: testCase.rule?.name.trim() ?? "" });

/**
 * Custom fields of the tree: folder levels, the feature, the rule. Levels deeper than the folders of
 * these files and a rule field no scenario fills are left out, so no empty field is created.
 */
export function gherkinTreeFields(cases: GherkinCase[], profile: Profile): string[] {
  const depth = Math.max(0, ...cases.map((testCase) => testCase.folders.length));
  const { featureField, ruleField } = profile.gherkin;
  const withRule = ruleField && cases.some((testCase) => transformGherkinCase(testCase, testCase.key, profile).planned.customFields[ruleField]);
  return [...new Set([...profile.structure.levels.slice(0, depth), featureField, withRule ? ruleField : null].filter((name): name is string => Boolean(name)))];
}

/** A file the parser refuses: reported with its line, like a record that cannot be imported. */
export function brokenFileSkipped(file: BrokenFile): CaseSkipped {
  const text = `${file.file}, line ${file.line}: the file is not valid Gherkin, its scenarios are not imported. ${file.message}`;
  return new CaseSkipped(text, {
    code: "gherkin-invalid",
    text,
    summary: "Some feature files are not valid Gherkin; their scenarios are not imported.",
    hint: "The Feature files step tells what is wrong in each file. Correct the files and upload them again. A file with keywords in another language needs a first line such as \"# language: de\".",
    fix: { step: "file" },
  });
}

/** Backgrounds as shared steps; everything else a feature file holds is text. */
export function gherkinAssets(loaded: LoadedFeatures): SourceAssets {
  return {
    ...noAssets,
    sourceName: "the feature files",
    sharedStep: async (id) => {
      const shared = loaded.sharedSteps.get(id);
      if (!shared) {
        throw new Error(`Background ${id} is not in the feature files.`);
      }
      return shared;
    },
  };
}

/** Whether the trial selection names this scenario: its id, its name, the name of its outline, its file or a folder around it. */
export function selectedCase(entry: { key: string; name: string; file: string; outline?: string }, only: string[]): boolean {
  const wanted = only.map((value) => value.trim().toLowerCase().replace(/^\/+|\/+$/g, "")).filter(Boolean);
  const file = entry.file.toLowerCase();
  return wanted.length === 0 || wanted.some((value) => [entry.key.toLowerCase(), entry.name.toLowerCase(), entry.outline?.toLowerCase(), file].includes(value) || `/${file}`.includes(`/${value}/`) || `/${file}`.endsWith(`/${value}`));
}

// ---------------------------------------------------------------- preview and discovery

const effective = (profile: Profile, fields: SourceFieldInfo[]): Profile => ({ ...profile, fields: mergeSuggestedMappings(profile.fields, fields, null) });

export async function previewGherkin(profile: Profile, files: FileStore): Promise<GherkinPreview> {
  const loaded = await loadGherkin(profile, files);
  const keys = caseKeys(loaded.cases, effective(profile, gherkinFields(loaded.cases)));
  return {
    fileCount: loaded.fileCount,
    caseCount: loaded.cases.length,
    outlineCount: loaded.outlineCount,
    commonFolder: loaded.commonFolder,
    otherFiles: loaded.otherFiles,
    skippedFiles: loaded.skippedFiles,
    broken: loaded.broken,
    sample: loaded.cases.slice(0, 10).map((testCase, index) => ({ id: keys[index]!, name: testCase.name, path: [...testCase.folders, testCase.featureName, placeOf(testCase).rule].filter(Boolean), file: testCase.file, line: testCase.line, steps: testCase.scenario.steps.length })),
    // Broken files are listed on their own.
    warnings: loaded.broken.length > 0 ? loaded.warnings.slice(1) : loaded.warnings,
  };
}

export async function discoverGherkin(profile: Profile, files: FileStore): Promise<SourceDiscovery> {
  const loaded = await loadGherkin(profile, files);
  const fields = gherkinFields(loaded.cases);
  const keys = caseKeys(loaded.cases, effective(profile, fields));
  const paths = loaded.cases.map((testCase) => testCase.folders);
  const levels = levelsOf(paths);
  const distinct = [...new Map(paths.map((path) => [path.join(SEPARATOR), path])).values()].filter((path) => path.length > 0).sort((a, b) => b.length - a.length);
  const places = [...new Map(loaded.cases.map(placeOf).map((place) => [[...place.folders, place.feature, place.rule].join(SEPARATOR), place])).values()];
  // One feature stands in the files as often as it has scenarios; two features may share a name.
  const features = [...new Map(loaded.cases.map((testCase) => [testCase.feature, testCase.featureName])).values()];
  const rules = [...new Map(loaded.cases.flatMap((testCase) => (testCase.rule?.name.trim() ? [[testCase.rule, testCase.rule.name.trim()] as const] : []))).values()];
  const named = (names: string[]) => ({ count: names.length, examples: [...new Set(names)].slice(0, 5) });
  const warnings = [...loaded.warnings];
  const withId = fields.find((field) => field.systemName === FIELD.allureId);
  // Nothing to warn about once the user chose another target.
  if (withId && (profile.fields.find((field) => field.source === FIELD.allureId)?.target.kind ?? "allureId") === "allureId") {
    const usable = loaded.cases.filter((testCase) => !testCase.sharedAllureId && testCase.tags.some((tag) => tag.kind === "allureId")).length;
    const shared = loaded.cases.filter((testCase) => testCase.sharedAllureId).length;
    if (shared > 0) {
      warnings.push(`${shared} test case(s) share an Allure TestOps id with another one, for example rows of one Scenario Outline. These ids are not used, because the test cases would overwrite each other.`);
    }
    if (usable > 0) {
      warnings.push(`${usable} scenario(s) carry the id of an Allure TestOps test case in their tags. Those test cases are updated, not created. If the ids belong to another Allure TestOps or project, set "Allure TestOps id" to "Do not migrate" on the Fields step.`);
    }
  }
  return {
    source: "gherkin",
    project: { id: 0, name: loaded.fileName, suiteMode: 1 },
    suites: [],
    structure: [{ suite: { id: 0, name: loaded.fileName }, sectionCount: levels.reduce((sum, level) => sum + level.sectionCount, 0), maxDepth: levels.length, levels, examplePaths: distinct.slice(0, 5) }],
    maxDepth: levels.length,
    levels,
    // Places with a rule first among equally deep ones: they show every part of the mapping.
    gherkin: { features: named(features), rules: named(rules), places: places.sort((a, b) => b.folders.length - a.folders.length || Number(Boolean(b.rule)) - Number(Boolean(a.rule))).slice(0, 5) },
    fields,
    sampledCases: loaded.cases.length,
    sampleCaseIds: loaded.cases.slice(0, 100).map((testCase, index) => ({ id: keys[index]!, name: testCase.name })),
    warnings,
  };
}
