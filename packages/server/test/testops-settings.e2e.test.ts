import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestOpsMock, type TestOpsMockOptions, type TestOpsMockState } from "@atm/mocks";
import { newProfile, type Profile, type RunSummary, type SettingsSectionKey, type SettingsSectionResult } from "@atm/shared";
import { RunManager } from "../src/engine/runner.js";
import { checkTestOps } from "../src/routes/checks.js";
import { FileStore } from "../src/storage/fileStore.js";
import { RunStore } from "../src/storage/runs.js";
import { TestOpsClient } from "../src/testops/client.js";

type Mock = ReturnType<typeof createTestOpsMock>;

describe("copy of project settings between two Allure TestOps", () => {
  // Ids of the source start elsewhere: anything copied by id instead of by name points to nothing.
  const source = createTestOpsMock({ demoSettings: true, firstId: 5000 });
  const mocks: Mock[] = [source];
  let dataDir: string;
  let store: RunStore;
  let runner: RunManager;
  const url = (mock: Mock) => `http://127.0.0.1:${(mock.app.server.address() as AddressInfo).port}/`;
  const clientOf = (mock: Mock) => new TestOpsClient({ endpoint: url(mock), apiToken: "demo-api-token", insecureTls: false });

  /** A target of its own for every test, so that they do not see each other's settings. */
  async function newTarget(options: TestOpsMockOptions = {}): Promise<Mock> {
    const mock = createTestOpsMock({ projectDefaults: true, ...options });
    mocks.push(mock);
    await mock.app.listen({ port: 0, host: "127.0.0.1" });
    return mock;
  }

  beforeAll(async () => {
    await source.app.listen({ port: 0, host: "127.0.0.1" });
    dataDir = await mkdtemp(join(tmpdir(), "atm-settings-"));
    store = new RunStore(dataDir);
    runner = new RunManager(store, { files: new FileStore(dataDir), retryPauseMs: 10 });
    const testCase = await clientOf(source).createTestCase(1, "Pay by card");
    const component = source.state.customFields.find((field) => field.name === "Component")!;
    // Without a value of the required field: the case must still arrive as it is.
    await clientOf(source).setCustomFieldValues(testCase.id, [{ name: "Payments", customField: { id: 2 } }]);
    expect(component.id).toBeGreaterThan(5000);
  });

  afterAll(async () => {
    await Promise.all(mocks.map((mock) => mock.app.close()));
    await rm(dataDir, { recursive: true, force: true });
  });

  function profile(id: string, target: Mock, targetName: string, sections?: SettingsSectionKey[]): Profile {
    const p = newProfile(id, id, new Date(), "testops");
    p.testopsSource.connection = { endpoint: url(source), apiToken: "demo-api-token", insecureTls: false };
    p.testopsSource.projects = [{ sourceId: 1, sourceName: "Demo", targetName }];
    p.testopsSource.integrations = { "1": 5 };
    p.testopsSource.settings.enabled = true;
    if (sections) {
      p.testopsSource.settings.sections = sections;
    }
    p.testops.connection = { endpoint: url(target), apiToken: "demo-api-token", insecureTls: false };
    return p;
  }

  async function run(p: Profile, dryRun = false): Promise<RunSummary> {
    const started = runner.start(p, dryRun);
    while (runner.isActive(p.id, started.id)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return (await store.get(p.id, started.id))!;
  }

  const messages = async (p: Profile, summary: RunSummary) => (await store.log(p.id, summary.id)).map((entry) => entry.message);
  const sections = (summary: RunSummary) => new Map<SettingsSectionKey, SettingsSectionResult>(summary.settings![0]!.sections.map((section) => [section.key, section]));
  const failures = (summary: RunSummary) => (summary.problems ?? []).filter((problem) => problem.level === "error").map((problem) => `${problem.title} ${problem.detail}`);
  const projectId = async (mock: Mock, name: string) => (await clientOf(mock).projects()).find((project) => project.name === name)!.id;
  const list = (state: TestOpsMockState, path: string, project: number) => (state.settings.lists[path] ?? []).filter((entry) => entry.projectId === project);
  const byName = <T extends { name?: unknown }>(entries: T[], name: string) => entries.find((entry) => entry.name === name)!;

  it("writes nothing on a dry run and lists what would be created for the whole instance", async () => {
    const target = await newTarget();
    // Lists the fake sets up empty when they are read do not count.
    const snapshot = () => JSON.stringify(target.state, (_key, value: unknown) => (Array.isArray(value) && value.length === 0 ? undefined : value));
    const before = snapshot();
    const p = profile("dry", target, "Shop");
    const summary = await run(p, true);
    expect(summary.error).toBeNull();
    expect(summary.status).toBe("finished");
    expect(snapshot()).toBe(before);
    expect(await clientOf(target).projects()).toHaveLength(2);
    const log = await messages(p, summary);
    expect(log).toContain('Custom fields: custom field "Component" will be created for the whole target instance.');
    expect(log).toContain('Environments: environment variable "Browser" will be created for the whole target instance.');
    expect(log).toContain('Trees: tree "Components" will be created.');
    expect(sections(summary).get("customFields")).toMatchObject({ shared: 2, failed: 0 });
    expect(failures(summary)).toEqual([]);
  });

  it("copies all settings and the test cases, matching everything by name", async () => {
    const target = await newTarget();
    const { state } = target;
    const p = profile("full", target, "Shop");
    const summary = await run(p);
    expect(summary.error).toBeNull();
    expect(failures(summary)).toEqual([]);
    expect(summary.counters).toMatchObject({ total: 1, created: 1, failed: 0 });
    const project = await projectId(target, "Shop");

    expect(await clientOf(target).http.get(`api/rs/project/${project}`)).toMatchObject({ description: "Web shop", isPublic: false });
    expect(state.settings.single[`launchclose:${project}`]).toEqual({ projectId: project, enabled: true, delay: 24 });
    expect(list(state, "api/rs/projectproperty", project)).toMatchObject([{ name: "report.language", value: "en" }]);
    expect(list(state, "api/rs/cleanerschema", project)).toMatchObject([{ status: "passed", target: "scenario", delay: 72 }]);
    expect(list(state, "api/rs/testcaseupdateschema", project)).toMatchObject([{ field: "description", policy: "ALWAYS" }]);
    expect(list(state, "labelValue", project)).toMatchObject([{ name: "team", value: "payments" }]);

    // Release statuses: the default "closed" the source lacks is gone, the workflow is the one of the source.
    const releaseStatuses = list(state, "api/rs/project/release-status", project);
    expect(releaseStatuses.map((status) => status.code).sort()).toEqual(["open", "planned"]);
    const releases = list(state, "api/rs/project/release-workflow", project);
    expect(releases.map((workflow) => [workflow.name, workflow.isDefault])).toEqual([["Shop releases", true]]);
    expect(releases[0]!.statuses).toEqual(["planned", "open"].map((code) => releaseStatuses.find((status) => status.code === code)!.id));

    // The field with its values; required, locked and the default value are set after the test cases.
    const component = byName(state.customFields, "Component");
    expect(state.settings.fieldFlags[component.id]).toEqual({ singleSelect: true });
    expect(state.settings.sharedValues[component.id]!.sort()).toEqual(["Cart", "Catalog"]);
    expect(state.settings.projectValues[`${project}:${component.id}`]).toEqual(["Checkout"]);
    const cart = component.id * 1000 + state.customFieldValues[component.id]!.indexOf("Cart");
    expect(state.settings.projectFieldFlags[`${project}:${component.id}`]).toEqual({ required: true, locked: true, defaultCustomFieldValueId: cart });
    expect(state.projectCustomFields[project]!.sort()).toEqual([1, 2, 3, component.id].sort());
    expect(state.testCases.filter((tc) => tc.projectId === project).map((tc) => tc.cfv)).toMatchObject([[{ name: "Payments", customField: { id: 2 } }]]);
    expect(list(state, "api/rs/cfschema", project)).toMatchObject([{ key: "component", customFieldId: component.id }]);

    const trees = state.trees.filter((tree) => tree.projectId === project);
    expect(trees.map((tree) => [tree.name, tree.fields.map((field) => field.id)])).toEqual([["Components", [component.id, 2]]]);

    expect(list(state, "api/rs/testlayerschema", project)).toMatchObject([{ key: "contract", testLayerId: byName(state.layers, "Contract").id }]);
    expect(list(state, "api/rs/evschema", project)).toMatchObject([{ key: "browser", envVarId: byName(state.settings.lists["api/rs/ev"]!, "Browser").id }]);
    const roles = await clientOf(target).all<{ id: number; name: string }>("api/rs/role");
    expect(list(state, "api/rs/roleschema", project).map((schema) => [schema.key, schema.roleId])).toEqual([["owner", -1], ["automated-by", byName(roles, "Automation engineer").id]]);

    const categories = await clientOf(target).all<{ name: string; projectId: number | null }>(`api/rs/project/${project}/category`);
    expect(categories.map((category) => [category.name, category.projectId])).toEqual([["Infrastructure", null], ["Slow backend", project]]);
    const rules = await clientOf(target).all<{ name: string; category: { name: string }; messageRegex: string }>(`api/rs/project/${project}/categorymatcher`);
    expect(rules.map((rule) => [rule.name, rule.category.name, rule.messageRegex])).toEqual([["Connection refused", "Infrastructure", ".*ECONNREFUSED.*"], ["Timeouts", "Slow backend", ".*timed out.*"]]);

    // The integration of the source is another one in the target, as chosen by the user.
    expect(list(state, "api/rs/issueschema", project)).toMatchObject([{ key: "jira", integrationId: 5 }]);
    expect(list(state, "api/rs/integration/export", project)).toMatchObject([{ integrationId: 5, projectKey: "SHOP", tcAql: 'tag = "smoke"' }]);
    expect(list(state, "api/rs/notification/webhook", project)).toMatchObject([{ name: "Chat", enabled: false, settings: { events: ["launch_closed"] } }]);

    const dashboards = list(state, "api/rs/dashboard", project);
    expect(dashboards.map((dashboard) => dashboard.name)).toEqual(["Overview"]);
    const widgets = state.settings.lists["api/rs/widget"]!.filter((widget) => widget.dashboardId === dashboards[0]!.id);
    expect(widgets.map((widget) => widget.name)).toEqual(["Components map", "One component"]);
    expect(widgets[0]).toMatchObject({ options: { treeId: trees[0]!.id, treeName: "Components", tcRql: "automated = true" }, gridPos: { w: 6, h: 4 } });

    const sets = state.settings.lists["api/rs/permissionset"]!;
    const group = byName(state.settings.lists["api/rs/accessgroup"]!, "Shop testers");
    expect(state.settings.groups[project]).toEqual([{ groupId: group.id, permissionSetId: byName(sets, "Commenter").id }]);
    // The owner of the token keeps their access, a user the target does not know is left to the user.
    expect(state.settings.collaborators[project]).toEqual([{ username: "jane", permissionSetId: 1 }]);

    const filters = list(state, "api/rs/filter", project);
    expect(filters.map((filter) => [filter.name, filter.base])).toEqual([["Checkout of contract tests", true]]);
    expect(JSON.parse(Buffer.from(String(filters[0]!.body), "base64").toString())).toEqual([
      { id: `cf.${component.id}`, type: "longArray", value: [component.id * 1000 + state.customFieldValues[component.id]!.indexOf("Checkout")] },
      { id: "layer", type: "longArray", value: [byName(state.layers, "Contract").id] },
    ]);

    // What only the user can do is listed, and addresses of webhooks are not logged.
    const byHand = (summary.problems ?? []).filter((problem) => problem.code === "settings-manual").flatMap((problem) => problem.cases.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))));
    for (const item of ['user \\"old.colleague\\"', 'filter of test cases \\"One member\\"', 'group \\"Shop testers\\"', 'dashboard \\"Overview\\"']) {
      expect(byHand.some((entry) => entry.includes(item) || entry.includes(item.replaceAll("\\", "")))).toBe(true);
    }
    expect((await messages(p, summary)).some((message) => message.includes("secret-part"))).toBe(false);

    // A second run finds everything as it should be.
    const again = await run(p);
    expect(failures(again)).toEqual([]);
    for (const section of again.settings![0]!.sections) {
      expect(section).toMatchObject({ shared: 0, created: 0, updated: 0, removed: 0, failed: 0 });
    }
    expect(again.counters).toMatchObject({ created: 0, updated: 1 });
  });

  it("does not start without administrator rights, not even a dry run", async () => {
    const target = await newTarget({ admin: false });
    const p = profile("noadmin", target, "Shop");
    for (const dryRun of [true, false]) {
      const summary = await run(p, dryRun);
      expect(summary.status).toBe("failed");
      expect(summary.error).toMatch(/not an administrator/);
      expect(summary.errorHint).toMatch(/ROLE_ADMIN/);
      expect(summary.errorFix).toEqual({ step: "connections" });
    }
    expect(await clientOf(target).projects()).toHaveLength(2);
    expect((await checkTestOps(p)).message).toMatch(/not an administrator \(ROLE_ADMIN\)/);

    // Test cases alone need no such rights.
    p.testopsSource.settings.enabled = false;
    expect((await run(p)).counters).toMatchObject({ created: 1, failed: 0 });
  });

  it("copies only the chosen settings, without test cases when they are turned off", async () => {
    const target = await newTarget();
    const p = profile("some", target, "Shop", ["environments", "testLayers"]);
    p.testopsSource.copyCases = false;
    const summary = await run(p);
    expect(summary.status).toBe("finished");
    expect(summary.settings![0]!.sections.map((section) => section.key)).toEqual(["environments", "testLayers"]);
    const project = await projectId(target, "Shop");
    expect(target.state.testCases).toEqual([]);
    expect(list(target.state, "api/rs/evschema", project)).toHaveLength(1);
    // Defaults of sections that were not chosen stay.
    expect(target.state.trees.filter((tree) => tree.projectId === project).map((tree) => tree.name)).toEqual(["Suites"]);
    expect(target.state.customFields.some((field) => field.name === "Component")).toBe(false);
    expect((await messages(p, summary)).at(-1)).toMatch(/Copy of project settings finished: 0 failed, 0 left to set by hand/);

    p.testopsSource.settings.enabled = false;
    expect((await run(p)).error).toMatch(/Neither test cases nor project settings/);
  });

  it("removes nothing from a project that existed before", async () => {
    const target = await newTarget();
    const api = clientOf(target);
    const { id: project } = await api.createProject("Shop");
    const summary = await run(profile("existing", target, "Shop"));
    expect(failures(summary)).toEqual([]);
    for (const section of summary.settings![0]!.sections) {
      expect(section.removed).toBe(0);
    }
    expect(target.state.trees.filter((tree) => tree.projectId === project).map((tree) => tree.name).sort()).toEqual(["Components", "Suites"]);
    expect(target.state.projectCustomFields[project]).toContain(4);
    // The dashboard has the name of one in the source, so it is left as it is.
    const dashboard = list(target.state, "api/rs/dashboard", project)[0]!;
    expect(target.state.settings.lists["api/rs/widget"]!.filter((widget) => widget.dashboardId === dashboard.id).map((widget) => widget.name)).toEqual(["Default widget"]);
  });

  it("goes on when a request fails or a version lacks a setting, and says so", async () => {
    const target = await newTarget({ missingSettings: ["launch-preferences"], failures: [{ method: "POST", path: /^\/api\/rs\/ev$/, times: 1, answer: 500 }] });
    const p = profile("broken", target, "Shop", ["project", "environments", "testLayers"]);
    p.testopsSource.copyCases = false;
    const summary = await run(p);
    expect(summary.status).toBe("finished");
    const counts = sections(summary);
    expect(counts.get("project")).toMatchObject({ failed: 0, manual: 1 });
    // The variable was not created, so the key that needs it cannot be either.
    expect(counts.get("environments")).toMatchObject({ shared: 0, created: 0, failed: 2 });
    expect(counts.get("testLayers")).toMatchObject({ shared: 1, created: 1, failed: 0 });
    expect(failures(summary).join()).toMatch(/Environments/);

    const again = await run(p);
    expect(sections(again).get("environments")).toMatchObject({ shared: 1, created: 1, failed: 0 });
  });
});
