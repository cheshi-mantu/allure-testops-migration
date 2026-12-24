import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestOpsMock, type TestOpsMockState } from "@atm/mocks";
import { mergeSuggestedMappings, newProfile, type Profile, type RunSummary } from "@atm/shared";
import { RunManager } from "../src/engine/runner.js";
import { prepareSource } from "../src/engine/sources.js";
import { discoverGherkin, previewGherkin } from "../src/gherkin/source.js";
import { FileStore } from "../src/storage/fileStore.js";
import { RunStore } from "../src/storage/runs.js";
import { discoverTestOps } from "../src/testops/discovery.js";

const SAMPLES = fileURLToPath(new URL("../../../dev/gherkin-samples", import.meta.url));

type Files = Record<string, Uint8Array>;
const text = (value: string) => new TextEncoder().encode(value);

async function samples(): Promise<Files> {
  const entries = await readdir(SAMPLES, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return Object.fromEntries(await Promise.all(files.map(async (path) => [`gherkin-samples/${relative(SAMPLES, path).split(sep).join("/")}`, new Uint8Array(await readFile(path))] as const)));
}

describe("Gherkin feature files to Allure TestOps migration", () => {
  const testops = createTestOpsMock();
  let state: TestOpsMockState;
  let endpoint: string;
  let dataDir: string;
  let files: FileStore;
  let store: RunStore;
  let runner: RunManager;

  beforeAll(async () => {
    await testops.app.listen({ port: 0, host: "127.0.0.1" });
    state = testops.state;
    endpoint = `http://127.0.0.1:${(testops.app.server.address() as AddressInfo).port}/`;
    dataDir = await mkdtemp(join(tmpdir(), "atm-gherkin-"));
    files = new FileStore(dataDir);
    store = new RunStore(dataDir);
    runner = new RunManager(store, { files });
  });

  afterAll(async () => {
    await testops.app.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function profileFor(id: string, content: Files, change: (profile: Profile) => void = () => undefined): Promise<Profile> {
    const profile = newProfile(id, id, new Date(), "gherkin");
    profile.options.migrationTagPrefix = id;
    profile.testops.connection = { endpoint, apiToken: "demo-api-token", insecureTls: false };
    profile.testops.scope.projectId = 1;
    await upload(profile, content);
    const [discovery, target] = await Promise.all([discoverGherkin(profile, files), discoverTestOps(profile)]);
    profile.fields = mergeSuggestedMappings([], discovery.fields, target);
    change(profile);
    return profile;
  }

  async function upload(profile: Profile, content: Files) {
    profile.gherkin.fileId = (await files.save("features.zip", Buffer.from(zipSync(content, { level: 0 })))).id;
  }

  async function run(profile: Profile, dryRun = false): Promise<RunSummary> {
    const started = runner.start(profile, dryRun);
    while (runner.isActive(profile.id, started.id)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return (await store.get(profile.id, started.id))!;
  }

  async function plannedOf(profile: Profile) {
    const source = await prepareSource(profile, { files }, () => undefined);
    const cases = await source.readCases(() => undefined, () => false);
    return (name: string) => source.transform(cases.find((entry) => entry.title === name)!).planned;
  }

  const migrated = (prefix: string) => state.testCases.filter((tc) => tc.tags.some((tag) => tag.startsWith(`${prefix}:`)));
  const cf = (tc: { cfv: { name: string; customField: { id: number } }[] }, name: string) =>
    tc.cfv.filter((v) => state.customFields.find((f) => f.id === v.customField.id)?.name === name).map((v) => v.name);
  const content = async (kind: "testcase" | "sharedstep", id: number) =>
    (await fetch(`${endpoint}api/rs/${kind}/attachment/${id}/content`, { headers: { Authorization: "Api-Token demo-api-token" } })).text();

  it("migrates the whole folder of samples, twice without duplicates", async () => {
    const profile = await profileFor("samples", await samples(), (p) => {
      p.structure.levels = ["Area", "Part"];
      // The ids of the samples belong to no real project.
      p.fields.find((field) => field.source === "gherkin:allureId")!.target = { kind: "tag" };
    });
    const preview = await previewGherkin(profile, files);
    expect(preview).toMatchObject({ fileCount: 41, caseCount: 79, commonFolder: "gherkin-samples" });
    expect(preview.broken).toHaveLength(7);
    expect(preview.broken.every((file) => file.line > 0 && file.message)).toBe(true);

    const dry = await run(profile, true);
    expect(dry.status).toBe("finished");
    expect(migrated("samples")).toHaveLength(0);

    const first = await run(profile);
    expect(first.counters).toMatchObject({ total: 86, created: 79, failed: 0, skipped: 7 });
    expect(JSON.stringify(first.problems)).toContain("not valid Gherkin");
    expect(migrated("samples")).toHaveLength(79);

    const second = await run(profile);
    expect(second.counters).toMatchObject({ created: 0, updated: 79, failed: 0, skipped: 7 });
    expect(migrated("samples")).toHaveLength(79);
  });

  const ORDER = (amount: number) => `@web @OWNER=nobody @EPIC:Sales
Feature: Orders
  Orders of a shop.

  Background:
    Given a shop
      | name |
      | Main |

  @critical @jira:AE-1
  Scenario Outline: Create an order of <amount>
    When I send
      """json
      { "amount": ${amount} }
      """
    And I send users
      | user |
      | a, b |
    Then the order is <state>

    @fast
    Examples: small
      | amount | state |
      | 1      | open  |
      | 2      | paid  |

  Rule: Refunds
    Background:
      Given a paid order
        """
        paid
        """
    Scenario: Refund an order
      When I refund it
      Then the money is back
`;

  it("keeps the structure, parameters, tags and files of steps", async () => {
    const profile = await profileFor("orders", { "src/shop/orders.feature": text(ORDER(1)), "src/admin/other.feature": text("Feature: Other\n  Scenario: S\n    Given a") }, (p) => {
      p.structure.levels = ["Area"];
      p.gherkin.ruleField = "Rule";
    });
    const discovery = await discoverGherkin(profile, files);
    expect(discovery.levels.map((level) => level.examples)).toEqual([["admin", "shop"]]);
    expect(discovery.gherkin).toMatchObject({ features: { count: 2, examples: ["Other", "Orders"] }, rules: { count: 1, examples: ["Refunds"] } });
    expect(discovery.gherkin!.places[0]).toEqual({ folders: ["shop"], feature: "Orders", rule: "Refunds" });

    const planned = await plannedOf(profile);
    const outline = planned("Create an order of <amount>");
    expect(outline.scenario.map((step) => step.type === "step" && [step.body, step.attachments.map((file) => file.fileName)])).toEqual([
      ["Given a shop", ["background-1-table-1.csv"]],
      ["When I send", ["step-1.json"]],
      ["And I send users", ["step-2-table-1.csv"]],
      ["Then the order is <state>", []],
    ]);
    expect(outline.examples).toEqual([
      [{ name: "amount", value: "1" }, { name: "state", value: "open" }],
      [{ name: "amount", value: "2" }, { name: "state", value: "paid" }],
    ]);
    expect(outline.tags).toEqual(expect.arrayContaining(["web", "fast", "jira:ae-1"]));
    expect(outline.customFields).toEqual({ Area: ["shop"], Feature: ["Orders"], Epic: ["Sales"], Severity: ["critical"] });
    expect(outline.description).toBe("### Examples\n\n**small**\n\n### Feature\n\nOrders of a shop.\n\n### Location\n\n- File: `src/shop/orders.feature`\n- Feature: `Orders`\n- Scenario Outline: `Create an order of <amount>`");
    const refund = planned("Refund an order");
    expect(refund.description).toContain("- File: `src/shop/orders.feature`\n- Feature: `Orders`\n- Rule: `Refunds`\n- Scenario: `Refund an order`");
    expect(refund.customFields).toMatchObject({ Rule: ["Refunds"] });
    expect(refund.scenario.map((step) => step.type === "step" && step.attachments.map((file) => file.fileName))).toEqual([["background-1-table-1.csv"], ["rule-background-1.txt"], [], []]);

    expect((await run(profile)).counters).toMatchObject({ created: 3, failed: 0 });
    const written = migrated("orders").find((tc) => tc.name === "Create an order of <amount>")!;
    expect(cf(written, "Area")).toEqual(["shop"]);
    const json = written.attachments.find((file) => file.name === "step-1.json")!;
    expect(await content("testcase", json.id)).toBe('{ "amount": 1 }');
    expect(await content("testcase", written.attachments.find((file) => file.name === "step-2-table-1.csv")!.id)).toBe('user\n"a, b"\n');

    // The file moves to another folder and its JSON changes: the same case, the same attachment, new content.
    await upload(profile, { "src/sales/new.feature": text(ORDER(5)), "src/admin/other.feature": text("Feature: Other\n  Scenario: S\n    Given a") });
    expect((await run(profile)).counters).toMatchObject({ created: 0, updated: 3 });
    expect(cf(written, "Area")).toEqual(["sales"]);
    expect(written.description).toContain("- File: `src/sales/new.feature`");
    expect(written.attachments.filter((file) => file.name === "step-1.json")).toEqual([json]);
    expect(await content("testcase", json.id)).toBe('{ "amount": 5 }');
  });

  it("keeps features in one field whatever the depth of their folders, and builds the tree from folders down to rules", async () => {
    const treeOf = (name: string) => state.trees.find((tree) => tree.name === name)!.fields.map((field) => state.customFields.find((cf) => cf.id === field.id)!.name);
    const rule = "\n  Rule: Codes\n    Scenario: Three\n      Given a";
    const profile = await profileFor("depth", { "api/health.feature": text("Feature: Health\n  Scenario: One\n    Given a"), "web/shop/cart.feature": text(`Feature: Cart\n  @FEATURE:Basket @STORY:Add\n  Scenario: Two\n    Given a${rule}`) }, (p) => {
      p.structure.levels = ["Area", "Part", "Gone"];
      p.structure.treeName = "Depth";
    });
    const planned = await plannedOf(profile);
    expect(planned("One").customFields).toEqual({ Area: ["api"], Feature: ["Health"] });
    // The tag names the feature and the story instead of the file.
    expect(planned("Two").customFields).toEqual({ Area: ["web"], Part: ["shop"], Feature: ["Basket"], Story: ["Add"] });
    expect(planned("Three").customFields).toEqual({ Area: ["web"], Part: ["shop"], Feature: ["Cart"], Story: ["Codes"] });
    expect((await run(profile)).counters).toMatchObject({ created: 3, failed: 0 });
    expect(treeOf("Depth")).toEqual(["Area", "Part", "Feature", "Story"]);

    // One file: no folders, and no field for rules that are not there.
    const single = await profileFor("single", { "a.feature": text("Feature: A\n  Scenario: One\n    Given a") }, (p) => {
      p.structure.treeName = "Single";
      p.gherkin.ruleField = "Never filled";
    });
    expect((await run(single)).counters).toMatchObject({ created: 1, failed: 0 });
    expect(treeOf("Single")).toEqual(["Feature"]);
    expect(state.customFields.some((field) => field.name === "Never filled")).toBe(false);
  });

  it("writes the location without descriptions too, and keeps backticks in names", async () => {
    const profile = await profileFor("location", { "a.feature": text("Feature: Use `x`\n  Scenario: One\n    Given a") });
    expect((await plannedOf(profile))("One").description).toBe("### Location\n\n- File: `a.feature`\n- Feature: `` Use `x` ``\n- Scenario: `One`");
  });

  it("makes a test case of every row of the Examples when asked to", async () => {
    const rows = (p: Profile) => void (p.gherkin.outlines = "rows");
    const profile = await profileFor("rows", { "src/shop/orders.feature": text(ORDER(1).replace('"amount": 1', '"amount": <amount>')) }, rows);
    expect(await previewGherkin(profile, files)).toMatchObject({ caseCount: 3, outlineCount: 1 });
    const open = (await plannedOf(profile))("Create an order of 1");
    expect(open.examples).toBeUndefined();
    expect(open.scenario.map((step) => step.type === "step" && step.body)).toEqual(["Given a shop", "When I send", "And I send users", "Then the order is open"]);
    expect(open.scenario.flatMap((step) => (step.type === "step" ? step.attachments : [])).find((file) => file.fileName === "step-1.json")!.content).toBe('{ "amount": 1 }');
    expect(open.tags).toEqual(expect.arrayContaining(["web", "fast"]));
    expect(open.description).toContain("- Scenario Outline: `Create an order of <amount>`\n- Examples: `small`\n- Row: `amount: 1, state: open`");

    expect((await run(profile)).counters).toMatchObject({ created: 3, failed: 0 });
    const second = migrated("rows").find((tc) => tc.name === "Create an order of 2")!;
    // A new first row changes no other case.
    await upload(profile, { "orders.feature": text(ORDER(1).replace("      | 1      | open  |", "      | 0      | empty |\n      | 1      | open  |")) });
    expect((await run(profile)).counters).toMatchObject({ created: 1, updated: 3 });
    expect(migrated("rows").filter((tc) => tc.name === "Create an order of 2")).toEqual([second]);
    // The trial run finds all rows by the name of the outline.
    profile.gherkin.onlyCases = ["Create an order of <amount>"];
    expect((await run(profile, true)).counters.total).toBe(3);
  });

  it("does not write several cases into one Allure TestOps test case", async () => {
    const outline = "Feature: F\n  @allure.id:77 @TestCaseKey=T1\n  Scenario Outline: Pay <n>\n    Given a\n    Examples:\n      | n |\n      | 1 |\n      | 2 |\n";
    const profile = await profileFor("sharedid", { "a.feature": text(outline) });
    expect((await plannedOf(profile))("Pay <n>").allureId).toBe(77);
    profile.gherkin.outlines = "rows";
    profile.fields.find((field) => field.source === "gherkin:key:TestCaseKey")!.target = { kind: "sourceId" };
    const planned = await plannedOf(profile);
    expect(planned("Pay 1").allureId).toBeUndefined();
    expect(planned("Pay 1").notes.map((note) => note.code)).toEqual(["gherkin-shared-allure-id"]);
    expect(planned("Pay 1").sourceId).toMatch(/^T1-[0-9a-f]{8}$/);
    expect(planned("Pay 1").sourceId).not.toBe(planned("Pay 2").sourceId);
    expect((await discoverGherkin(profile, files)).warnings.join()).toContain("2 test case(s) share an Allure TestOps id");
  });

  it("writes a background as a shared step or a precondition", async () => {
    const shared = await profileFor("shared", { "orders.feature": text(ORDER(1)) }, (p) => void (p.gherkin.background = "shared"));
    expect((await run(shared)).counters).toMatchObject({ created: 2, failed: 0 });
    await run(shared);
    const steps = state.sharedSteps.filter((step) => step.name.startsWith("Background: "));
    expect(steps.map((step) => step.name.replace(/ \[.*/, "")).sort()).toEqual(["Background: Orders", "Background: Orders / Refunds"]);
    const own = steps.find((step) => step.name.startsWith("Background: Orders ["))!;
    expect(await content("sharedstep", own.attachments[0]!.id)).toBe("name\nMain\n");
    expect(migrated("shared").find((tc) => tc.name === "Refund an order")!.scenario.filter((step) => step.data.type === "shared")).toHaveLength(2);

    const text1 = await profileFor("precondition", { "orders.feature": text(ORDER(1)) }, (p) => void (p.gherkin.background = "precondition"));
    const refund = (await plannedOf(text1))("Refund an order");
    expect(refund.precondition).toBe("- Given a shop\n\n  | name |\n  | --- |\n  | Main |\n\n- Given a paid order\n\n  ```txt\n  paid\n  ```");
    expect(refund.scenario).toHaveLength(2);
  });

  it("reads Allure ids, links and issues from tags, and a tag as the case id", async () => {
    const feature = "Feature: Labels\n  @allure.id:77 @allure.issue.UI-1:https://jira.example.com/browse/UI-1 @LINK=docs @TestCaseKey=CALC-T12\n  Scenario: Create\n    Given a\n";
    const profile = await profileFor("ids", { "a.feature": text(feature) });
    const target = (source: string) => profile.fields.find((field) => field.source === source)!;
    expect(target("gherkin:allureId").target).toEqual({ kind: "allureId" });
    let planned = (await plannedOf(profile))("Create");
    expect(planned).toMatchObject({ allureId: 77, links: [{ name: "UI-1", url: "https://jira.example.com/browse/UI-1" }] });
    expect(planned.tags).toContain("testcasekey=calc-t12");
    expect(planned.notes.map((note) => note.code)).toEqual(["link-not-url"]);

    target("gherkin:allureId").target = { kind: "ignore" };
    target("gherkin:link:issue").target = { kind: "issue", integrationId: 3 };
    target("gherkin:key:TestCaseKey").target = { kind: "sourceId" };
    planned = (await plannedOf(profile))("Create");
    expect(planned.issues).toEqual([{ key: "UI-1", integrationId: 3 }]);
    expect(planned.tags[0]).toBe("ids:calc-t12");
  });

  it("runs only chosen folders and explains an archive without feature files", async () => {
    const profile = await profileFor("trial", { "a/x.feature": text("Feature: X\n  Scenario: One\n    Given a"), "b/y.feature": text("Feature: Y\n  Scenario: Two\n    Given a"), "b/bad.feature": text("nonsense") }, (p) => void (p.gherkin.onlyCases = ["a"]));
    expect((await run(profile, true)).counters.total).toBe(1);
    await upload(profile, { "target/x.feature": text("Feature: X"), "readme.md": text("x") });
    await expect(discoverGherkin(profile, files)).rejects.toMatchObject({ explanation: { hint: expect.stringContaining("1 feature file(s) are in folders the settings skip") } });
  });
});
