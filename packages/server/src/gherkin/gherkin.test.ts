import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { examplesSink } from "../convert/examples.js";
import { docStringExtension, gherkinTextSteps } from "../convert/gherkin.js";
import { commonFolders, readFeatureFiles } from "./archive.js";
import { selectedCase, stableKeys } from "./source.js";
import { readTag } from "./tags.js";

const zip = (files: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)]))));

describe("tags", () => {
  it.each([
    ["@smoke", { kind: "tag", tag: "smoke" }],
    ["@allure.id:12", { kind: "allureId", tag: "allure.id:12", value: "12" }],
    ["@allure.label.allure_id:12", { kind: "allureId", tag: "allure.label.allure_id:12", value: "12" }],
    ["@allure.label.epic=Web", { kind: "label", tag: "allure.label.epic=Web", name: "epic", value: "Web" }],
    ["@OWNER=jane", { kind: "label", tag: "OWNER=jane", name: "owner", value: "jane" }],
    ["@SEVERITY:minor", { kind: "label", tag: "SEVERITY:minor", name: "severity", value: "minor" }],
    ["@EPIC:WebInterface", { kind: "label", tag: "EPIC:WebInterface", name: "epic", value: "WebInterface" }],
    ["@FEATURE:Labels", { kind: "label", tag: "FEATURE:Labels", name: "feature", value: "Labels" }],
    ["@story=CreateLabels", { kind: "label", tag: "story=CreateLabels", name: "story", value: "CreateLabels" }],
    ["@epic", { kind: "tag", tag: "epic" }],
    ["@Critical", { kind: "label", tag: "Critical", name: "severity", value: "critical" }],
    ["@allure.issue.UI-1:https://example.com/UI-1", { kind: "link", tag: "allure.issue.UI-1:https://example.com/UI-1", type: "issue", name: "UI-1", value: "https://example.com/UI-1" }],
    ["@TMSLINK=TMS-1", { kind: "link", tag: "TMSLINK=TMS-1", type: "tms", name: null, value: "TMS-1" }],
    ["@TestCaseKey=CALC-T12", { kind: "key", tag: "TestCaseKey=CALC-T12", name: "TestCaseKey", value: "CALC-T12" }],
    ["@retry(3)", { kind: "tag", tag: "retry(3)" }],
  ])("reads %s", (tag, meaning) => expect(readTag(tag)).toEqual(meaning));
});

describe("doc strings", () => {
  it.each([
    ["json", "x", "json"],
    ["application/json", "x", "json"],
    ["application/vnd.api+json; charset=utf-8", "x", "json"],
    ["markdown", "x", "md"],
    ["graphql", "query {}", "graphql.txt"],
    [undefined, '{ "a": 1 }', "json"],
    [undefined, '{ "a": <amount> }', "txt"],
    [undefined, '<?xml version="1.0"?><a/>', "xml"],
    [undefined, "plain", "txt"],
    ["../../etc", "x", "etc.txt"],
  ])("gives %s with %s the extension %s", (type, content, extension) => expect(docStringExtension(type, content)).toBe(extension));
});

describe("archive", () => {
  it("reads feature files of all folders and leaves out the rest", () => {
    const data = zip({ "repo/web/b.feature": "b", "repo/a.FEATURE": "a", "repo/notes.txt": "n", "repo/node_modules/x/c.feature": "c", "__MACOSX/repo/._a.feature": "m", "repo/.git/d.feature": "d" });
    const archive = readFeatureFiles("repo.zip", data, ["node_modules"]);
    expect(archive.files.map((file) => file.path)).toEqual(["repo/a.FEATURE", "repo/web/b.feature"]);
    expect(archive).toMatchObject({ otherFiles: 1, skippedFiles: 1 });
  });

  it("reads one feature file and refuses other files", () => {
    expect(readFeatureFiles("a.feature", Buffer.from("Feature: A"), []).files).toHaveLength(1);
    expect(() => readFeatureFiles("a.csv", Buffer.from("a,b"), [])).toThrow("neither a ZIP archive nor a .feature file");
    expect(() => readFeatureFiles("a.zip", Buffer.from("PK\u0003\u0004broken"), [])).toThrow("cannot be read as a ZIP archive");
  });

  it("finds the folders all files share", () => {
    expect(commonFolders(["src/test/web/a.feature", "src/test/api/b.feature"])).toEqual(["src", "test"]);
    expect(commonFolders(["src/a.feature", "b.feature"])).toEqual([]);
    expect(commonFolders(["src/web/a.feature"])).toEqual(["src", "web"]);
  });
});

describe("keys", () => {
  it("do not change with the file, unless the names repeat", () => {
    const [before] = stableKeys([{ names: ["Login", "", "Log in"], file: "a/login.feature" }]).keys;
    const moved = stableKeys([{ names: ["Login", "", "Log in"], file: "b/auth.feature" }, { names: ["Login", "", "Log in"], file: "c/login.feature" }, { names: ["Login", "", "Log in"], file: "c/login.feature" }]);
    expect(moved.keys[0]).toBe(before);
    expect(new Set(moved.keys).size).toBe(3);
    expect(moved.repeated).toBe(2);
  });

  it("select scenarios by id, name, file or folder", () => {
    const entry = { key: "abc", name: "Log in", file: "web/auth/login.feature" };
    expect(selectedCase(entry, [])).toBe(true);
    expect(["ABC", "log in", "web/auth", "/web/", "login.feature", "web/auth/login.feature"].every((only) => selectedCase(entry, [only]))).toBe(true);
    expect(selectedCase(entry, ["web/au", "log"])).toBe(false);
  });
});

describe("scenarios kept as text", () => {
  const sink = () => examplesSink("examples");

  it("keep a doc string and a table as files of their step", () => {
    const steps = gherkinTextSteps('Given the request\n"""json\n{\n  "a": 1\n}\n"""\nAnd users\n  | name |\n  | jane |\nThen it works', sink())!;
    expect(steps.map((step) => step.type === "step" && step.body)).toEqual(["Given the request", "And users", "Then it works"]);
    expect(steps.flatMap((step) => (step.type === "step" ? step.attachments : []))).toEqual([
      { sourceId: null, fileName: "step-1.json", content: '{\n  "a": 1\n}' },
      { sourceId: null, fileName: "step-2-table-1.csv", content: "name\njane\n" },
    ]);
  });

  it("read a scenario with its own title and Examples", () => {
    const examples = sink();
    const steps = gherkinTextSteps("@food\nScenario Outline: Eat\n  Given <n> apples\n  Examples:\n    | n |\n    | 1 |\n    | 2 |", examples)!;
    expect(steps.map((step) => step.type === "step" && step.body)).toEqual(["@food", "Scenario Outline: Eat", "Given <n> apples"]);
    expect(examples.examples).toHaveLength(2);
  });

  it("are left to the caller when they are not Gherkin", () => {
    expect(gherkinTextSteps("Open the page\nGiven a user", sink())).toBeNull();
    expect(gherkinTextSteps('Given text\n"""\nnot closed', sink())).toBeNull();
    expect(gherkinTextSteps("Given <a>\n@slow\nExamples:\n | a |\n | 1 |", sink())).toBeNull();
    expect(gherkinTextSteps("Scenario: One\n Given a\nScenario: Two\n Given b", sink())).toBeNull();
  });
});
