import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/** An entry of any settings list. */
export type Entry = { id: number } & Record<string, unknown>;

export interface TestOpsSettingsState {
  /** Entries by path, e.g. `api/rs/ev`. Entries of a project carry `projectId`. */
  lists: Record<string, Entry[]>;
  /** Flags of a custom field in every project. */
  fieldFlags: Record<number, { required?: boolean; locked?: boolean; singleSelect?: boolean }>;
  /** Flags of a custom field in one project, by `project:field`. */
  projectFieldFlags: Record<string, { required?: boolean; locked?: boolean; defaultCustomFieldValueId?: number }>;
  /** Names of values shared by all projects, by custom field. */
  sharedValues: Record<number, string[]>;
  /** Names of values a project has on top of them, by `project:field`. */
  projectValues: Record<string, string[]>;
  /** Shared categories and rules a project uses, by `project`. */
  attached: { category: Record<number, number[]>; matcher: Record<number, number[]> };
  /** Settings with one answer per project, by `name:project`. */
  single: Record<string, Record<string, unknown>>;
  /** Access by project. */
  groups: Record<number, { groupId: number; permissionSetId: number }[]>;
  collaborators: Record<number, { username: string; permissionSetId: number }[]>;
}

interface Named {
  id: number;
  name: string;
}

/** What the settings share with the rest of the fake. */
export interface SettingsContext {
  app: FastifyInstance;
  id: () => number;
  projects: (Named & Record<string, unknown>)[];
  customFields: Named[];
  projectCustomFields: Record<number, number[]>;
  customFieldValues: Record<number, string[]>;
  layers: Named[];
  roles: Named[];
  trees: (Named & { projectId: number; fields: { id: number }[] })[];
  accounts: { username: string }[];
  isAdmin: () => boolean;
  /** Settings this version answers with 404, e.g. `launch-preferences`. */
  missing: string[];
  pageOf: (items: unknown[], request: FastifyRequest) => unknown;
}

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const params = (request: FastifyRequest) => request.params as Record<string, string>;
const query = (request: FastifyRequest) => request.query as Record<string, string | undefined>;
const bodyOf = (request: FastifyRequest) => (request.body ?? {}) as Record<string, unknown>;
const idOf = (value: unknown) => Number((value as { id?: number } | undefined)?.id);

export const encodeCriteria = (criteria: unknown[]) => Buffer.from(JSON.stringify(criteria)).toString("base64");

export function registerSettings(context: SettingsContext): TestOpsSettingsState {
  const { app, id, projects, customFields, projectCustomFields, customFieldValues, layers, roles, trees, accounts, pageOf } = context;
  const state: TestOpsSettingsState = {
    lists: { "api/rs/permissionset": [
      { id: 1, name: "Owner", permissions: ["project:read", "project:write", "project:comment", "project:configure"] },
      { id: 2, name: "Reader", permissions: ["project:read"] },
    ] },
    fieldFlags: {},
    projectFieldFlags: {},
    sharedValues: {},
    projectValues: {},
    attached: { category: {}, matcher: {} },
    single: {},
    groups: {},
    collaborators: {},
  };
  const list = (path: string) => (state.lists[path] ??= []);
  const admin = () => context.isAdmin() || fail(403, "Access is denied");
  const existing = (entries: { id: number }[], wanted: unknown, what: string) => entries.some((entry) => entry.id === Number(wanted)) || fail(404, `${what} not found`);
  const noNulls = (body: Record<string, unknown>) => Object.values(body).includes(null) && fail(400, "must not be null");
  const project = (request: FastifyRequest) => projects.find((entry) => entry.id === Number(params(request).id)) ?? (fail(404, "Project not found") as never);

  // ---- lists of the whole instance
  for (const path of ["api/rs/ev", "api/rs/accessgroup", "api/rs/permissionset"]) {
    app.get(`/${path}`, async (request) => (path === "api/rs/ev" ? list(path) : pageOf(list(path), request)));
    app.post(`/${path}`, async (request) => {
      admin();
      const body = bodyOf(request);
      if (list(path).some((entry) => entry.name === body.name)) {
        fail(400, "Name must be unique");
      }
      const created = { ...body, id: id() };
      list(path).push(created);
      return created;
    });
  }
  app.post("/api/rs/role", async (request) => {
    admin();
    const role = { id: id(), name: String(bodyOf(request).name) };
    roles.push(role);
    return role;
  });

  // ---- lists of a project
  /** `check` refuses what Allure TestOps would; `show` adds the entry the id stands for. */
  const collection = (path: string, unique: string[], check: (body: Record<string, unknown>) => unknown = () => true, show: (entry: Entry) => Record<string, unknown> = (entry) => entry) => {
    app.get(`/${path}`, async (request) => {
      const { page: _page, size: _size, sort: _sort, activeOnly: _active, ...filter } = query(request);
      return pageOf(list(path).filter((entry) => Object.entries(filter).every(([key, value]) => String(entry[key]) === value)).map(show), request);
    });
    app.post(`/${path}`, async (request) => {
      const body = bodyOf(request);
      noNulls(body);
      check(body);
      if (unique.length > 0 && list(path).some((entry) => ["projectId", ...unique].every((key) => entry[key] === body[key]))) {
        fail(400, `${unique.join(", ")} must be unique`);
      }
      const created = { ...body, id: id() };
      list(path).push(created);
      return show(created);
    });
    app.patch(`/${path}/:id`, async (request) => {
      const entry = list(path).find((candidate) => candidate.id === Number(params(request).id)) ?? (fail(404, "Not found") as never);
      const body = bodyOf(request);
      check({ ...entry, ...body });
      return show(Object.assign(entry, body));
    });
    app.delete(`/${path}/:id`, async (request, reply) => {
      state.lists[path] = list(path).filter((candidate) => candidate.id !== Number(params(request).id));
      return reply.status(204).send();
    });
  };
  const named = (entries: Named[], wanted: unknown) => entries.find((entry) => entry.id === Number(wanted));
  collection("api/rs/evschema", ["key"], (body) => existing(list("api/rs/ev"), body.envVarId, "Environment variable"), (entry) => ({ ...entry, envVar: list("api/rs/ev").find((ev) => ev.id === entry.envVarId) }));
  collection("api/rs/testlayerschema", ["key"], (body) => existing(layers, body.testLayerId, "Test layer"), (entry) => ({ ...entry, testLayer: named(layers, entry.testLayerId) }));
  collection("api/rs/roleschema", ["key"], (body) => existing(roles, body.roleId, "Role"), (entry) => ({ ...entry, role: named(roles, entry.roleId) }));
  collection(
    "api/rs/cfschema",
    ["key"],
    (body) => (projectCustomFields[Number(body.projectId)] ?? []).includes(Number(body.customFieldId)) || fail(400, "Custom field is not in the project"),
    (entry) => ({ ...entry, customField: named(customFields, entry.customFieldId) }),
  );
  collection("api/rs/issueschema", ["key"]);
  collection("api/rs/testkeyschema", ["key"]);
  collection("api/rs/projectproperty", ["name"]);
  collection("api/rs/cleanerschema", ["status", "target"]);
  collection("api/rs/testcaseupdateschema", ["field"]);
  collection("api/rs/integration/export", []);
  collection("api/rs/dashboard", []);
  collection("api/rs/project/release-status", ["code"]);
  collection(
    "api/rs/project/release-workflow",
    ["name"],
    (body) => (body.statuses as number[]).forEach((status) => existing(list("api/rs/project/release-status").filter((entry) => entry.projectId === body.projectId), status, "Release status")),
    (entry) => ({ ...entry, isDefault: Boolean(entry.isDefault), statuses: (entry.statuses as number[]).map((status) => ({ id: status, code: list("api/rs/project/release-status").find((candidate) => candidate.id === status)?.code })) }),
  );
  app.post("/api/rs/project/release-workflow/:id/default", async (request) => {
    const all = list("api/rs/project/release-workflow");
    const chosen = all.find((entry) => entry.id === Number(params(request).id)) ?? (fail(404, "Not found") as never);
    all.filter((entry) => entry.projectId === chosen.projectId).forEach((entry) => (entry.isDefault = entry === chosen));
    return {};
  });
  collection("api/rs/widget", [], (body) => {
    const dashboard = list("api/rs/dashboard").find((entry) => entry.id === body.dashboardId) ?? (fail(404, "Dashboard not found") as never);
    const treeId = (body.options as { treeId?: number } | undefined)?.treeId;
    return treeId === undefined || existing(trees.filter((tree) => tree.projectId === dashboard.projectId), treeId, "Tree");
  });
  collection("api/rs/notification/webhook", ["name"], undefined, (entry) => ({ ...entry, enabled: entry.enabled ?? true }));
  for (const [action, enabled] of [["disable", false], ["enable", true]] as const) {
    app.post(`/api/rs/notification/webhook/:id/${action}`, async (request) => {
      list("api/rs/notification/webhook").find((entry) => entry.id === Number(params(request).id))!.enabled = enabled;
      return {};
    });
  }
  // The base filter has an address of its own, next to the filters.
  app.post("/api/rs/filter/base", async (request) => {
    const chosen = list("api/rs/filter").find((entry) => entry.id === bodyOf(request).filterId) ?? (fail(404, "Filter not found") as never);
    list("api/rs/filter").filter((entry) => entry.projectId === chosen.projectId && entry.type === chosen.type).forEach((entry) => (entry.base = entry === chosen));
    return {};
  });
  collection("api/rs/filter", ["name", "type"]);

  // ---- error categories
  for (const [path, attach, key] of [["api/rs/category", "category", "categoryId"], ["api/rs/categorymatcher", "matcher", "matcherId"]] as const) {
    const show = (entry: Entry) => ({ ...entry, projectId: entry.projectId ?? null, ...(attach === "matcher" ? { category: list("api/rs/category").find((category) => category.id === idOf(entry.category)) } : {}) });
    app.get(`/${path}`, async (request) => pageOf(list(path).filter((entry) => !entry.projectId).map(show), request));
    app.post(`/${path}`, async (request) => {
      const body = bodyOf(request);
      if (!body.projectId) {
        admin();
      }
      if (attach === "matcher") {
        const category = list("api/rs/category").find((entry) => entry.id === idOf(body.category)) ?? (fail(404, "Category not found") as never);
        if (!body.projectId && category.projectId) {
          fail(400, "A shared rule needs a shared category");
        }
      }
      const created = { ...body, id: id() };
      list(path).push(created);
      return show(created);
    });
    const suffix = attach === "category" ? "category" : "categorymatcher";
    app.get(`/api/rs/project/:id/${suffix}`, async (request) => {
      const { id: projectId } = project(request);
      return pageOf(list(path).filter((entry) => entry.projectId === projectId || (state.attached[attach][projectId] ?? []).includes(entry.id)).map(show), request);
    });
    app.post(`/api/rs/project/:id/${suffix}`, async (request) => {
      existing(list(path).filter((entry) => !entry.projectId), bodyOf(request)[key], "Shared entry");
      (state.attached[attach][project(request).id] ??= []).push(Number(bodyOf(request)[key]));
      return {};
    });
  }

  // ---- project
  app.patch("/api/rs/project/:id", async (request) => Object.assign(project(request), bodyOf(request)));
  for (const name of ["launchclose", "launchlivedoc", "launch-preferences", "user-display-mode"]) {
    if (context.missing.includes(name)) {
      continue;
    }
    app.get(`/api/rs/projectsettings/${name}`, async (request) => ({ projectId: Number(query(request).projectId), ...state.single[`${name}:${query(request).projectId}`] }));
    app.patch(`/api/rs/projectsettings/${name}`, async (request) => (state.single[`${name}:${String(bodyOf(request).projectId)}`] = bodyOf(request)));
  }
  app.get("/api/rs/project/:id/label", async (request) => pageOf(list("label").filter((entry) => entry.projectId === project(request).id), request));
  app.post("/api/rs/project/:id/label", async (request) => {
    const label = { id: id(), projectId: project(request).id, name: bodyOf(request).name };
    list("label").push(label);
    return label;
  });
  app.get("/api/rs/project/:id/label/value", async (request) => pageOf(list("labelValue").filter((entry) => entry.projectId === project(request).id && entry.name === query(request).name), request));
  app.post("/api/rs/project/:id/label/value", async (request) => {
    const value = { id: id(), projectId: project(request).id, ...bodyOf(request) };
    list("labelValue").push(value);
    return value;
  });

  // ---- access
  const setName = (setId: number) => list("api/rs/permissionset").find((set) => set.id === setId)?.name;
  app.get("/api/rs/project/access/:id/group", async (request) =>
    pageOf((state.groups[project(request).id] ?? []).map((entry) => ({ group: list("api/rs/accessgroup").find((group) => group.id === entry.groupId), permissionSetId: entry.permissionSetId, permissionSetName: setName(entry.permissionSetId) })), request),
  );
  app.post("/api/rs/project/access/:id/group", async (request) => {
    const projectId = project(request).id;
    for (const entry of bodyOf(request).groups as { groupId: number; permissionSetId: number }[]) {
      existing(list("api/rs/accessgroup"), entry.groupId, "Group");
      existing(list("api/rs/permissionset"), entry.permissionSetId, "Permission set");
      state.groups[projectId] = [...(state.groups[projectId] ?? []).filter((other) => other.groupId !== entry.groupId), entry];
    }
    return {};
  });
  app.get("/api/rs/project/access/:id/collaborator", async (request) => pageOf((state.collaborators[project(request).id] ?? []).map((entry) => ({ ...entry, permissionSetName: setName(entry.permissionSetId) })), request));
  app.post("/api/rs/project/access/:id/collaborator", async (request) => {
    const projectId = project(request).id;
    for (const entry of bodyOf(request).collaborators as { username: string; permissionSetId: number }[]) {
      if (!accounts.some((account) => account.username === entry.username)) {
        fail(404, "User not found");
      }
      existing(list("api/rs/permissionset"), entry.permissionSetId, "Permission set");
      state.collaborators[projectId] = [...(state.collaborators[projectId] ?? []).filter((other) => other.username !== entry.username), entry];
    }
    return {};
  });

  // ---- custom fields and their values
  const valueId = (fieldId: number, name: string) => {
    const names = (customFieldValues[fieldId] ??= []);
    if (!names.includes(name)) {
      names.push(name);
    }
    return fieldId * 1000 + names.indexOf(name);
  };
  const asValues = (fieldId: number, names: string[]) => names.map((name) => ({ id: valueId(fieldId, name), name }));
  const valuesInProject = (projectId: number, fieldId: number, global?: string) => {
    const shared = state.sharedValues[fieldId] ?? [];
    const own = (state.projectValues[`${projectId}:${fieldId}`] ?? []).filter((name) => !shared.includes(name));
    return global === "true" ? shared : global === "false" ? own : [...shared, ...own];
  };
  app.get("/api/rs/project/:id/cfv", async (request) => {
    const { customFieldId, global, query: needle = "" } = query(request);
    return pageOf(asValues(Number(customFieldId), valuesInProject(project(request).id, Number(customFieldId), global).filter((name) => name.toLowerCase().includes(needle.toLowerCase()))), request);
  });
  app.post("/api/rs/project/:id/cfv", async (request) => {
    const projectId = project(request).id;
    const name = String(bodyOf(request).name);
    const fieldId = idOf(bodyOf(request).customField);
    if (!(projectCustomFields[projectId] ?? []).includes(fieldId)) {
      fail(400, "Custom field is not in the project");
    }
    if (state.projectFieldFlags[`${projectId}:${fieldId}`]?.locked) {
      fail(400, "Custom field is locked");
    }
    if (valuesInProject(projectId, fieldId).includes(name)) {
      fail(400, "Value exists");
    }
    (state.projectValues[`${projectId}:${fieldId}`] ??= []).push(name);
    return { id: valueId(fieldId, name), name };
  });
  app.post("/api/rs/cfv", async (request) => {
    admin();
    const name = String(bodyOf(request).name);
    const fieldId = idOf(bodyOf(request).customField);
    existing(customFields, fieldId, "Custom field");
    if ((customFieldValues[fieldId] ?? []).includes(name)) {
      fail(400, "Value exists");
    }
    (state.sharedValues[fieldId] ??= []).push(name);
    return { id: valueId(fieldId, name), name };
  });
  app.get("/api/rs/cfv/:id", async (request) => {
    const wanted = Number(params(request).id);
    const name = customFieldValues[Math.floor(wanted / 1000)]?.[wanted % 1000];
    return name === undefined ? fail(404, "Value not found") : { id: wanted, name };
  });
  app.get("/api/rs/cf/:id", async (request) => named(customFields, params(request).id) ?? fail(404, "Custom field not found"));
  app.patch("/api/rs/project/:id/cf/:field", async (request) => {
    const projectId = project(request).id;
    const fieldId = Number(params(request).field);
    const body = bodyOf(request);
    noNulls(body);
    const everywhere = state.fieldFlags[fieldId] ?? {};
    if ((body.required === false && everywhere.required) || (body.locked === false && everywhere.locked)) {
      fail(400, "The custom field is required or locked in all projects");
    }
    if (body.locked === true && valuesInProject(projectId, fieldId).length === 0) {
      fail(400, "A locked custom field needs values");
    }
    return Object.assign((state.projectFieldFlags[`${projectId}:${fieldId}`] ??= {}), body);
  });
  app.delete("/api/rs/cfproject/remove", async (request, reply: FastifyReply) => {
    const { customFieldId, projectId } = query(request);
    if (trees.some((tree) => tree.projectId === Number(projectId) && tree.fields.some((field) => field.id === Number(customFieldId)))) {
      fail(400, "Custom field is used in a tree");
    }
    projectCustomFields[Number(projectId)] = (projectCustomFields[Number(projectId)] ?? []).filter((field) => field !== Number(customFieldId));
    return reply.status(204).send();
  });
  app.patch("/api/rs/tree/:id", async (request) => Object.assign(trees.find((tree) => tree.id === Number(params(request).id)) ?? (fail(404, "Tree not found") as never), bodyOf(request)));
  app.delete("/api/rs/tree/:id", async (request, reply: FastifyReply) => {
    trees.splice(0, trees.length, ...trees.filter((tree) => tree.id !== Number(params(request).id)));
    return reply.status(204).send();
  });
  return state;
}

/** What a new project comes with. */
export function addProjectDefaults(context: SettingsContext, state: TestOpsSettingsState, projectId: number): void {
  const { id } = context;
  const push = (path: string, entry: Record<string, unknown>) => {
    const created = { ...entry, projectId, id: id() };
    (state.lists[path] ??= []).push(created);
    return created;
  };
  context.projectCustomFields[projectId] = [1, 2, 3, 4];
  context.trees.push({ id: id(), projectId, name: "Suites", fields: [{ id: 1 }, { id: 2 }] });
  push("api/rs/roleschema", { key: "owner", roleId: -1 });
  push("api/rs/roleschema", { key: "lead", roleId: 2 });
  const dashboard = push("api/rs/dashboard", { name: "Overview" });
  (state.lists["api/rs/widget"] ??= []).push({ id: id(), dashboardId: dashboard.id, name: "Default widget", type: "launches" });
  const statuses = ["open", "closed"].map((code) => push("api/rs/project/release-status", { code, category: code.toUpperCase(), color: "#cccccc", isActive: true, isSystem: code === "open", translations: {} }).id);
  push("api/rs/project/release-workflow", { name: "Default", isDefault: true, statuses });
}

/** Fills project 1 with settings of every kind, for tests and for trying the copy of settings. */
export function addDemoSettings(context: SettingsContext, state: TestOpsSettingsState): void {
  const { id, customFields, customFieldValues, layers, roles, trees } = context;
  const projectId = 1;
  const push = (path: string, entry: Record<string, unknown>) => {
    const created = { ...entry, id: id() };
    (state.lists[path] ??= []).push(created);
    return created.id;
  };
  const inProject = (path: string, entry: Record<string, unknown>) => push(path, { projectId, ...entry });
  const value = (fieldId: number, name: string) => {
    const names = (customFieldValues[fieldId] ??= []);
    return fieldId * 1000 + (names.includes(name) ? names.indexOf(name) : names.push(name) - 1);
  };
  Object.assign(context.projects[0]!, { description: "Web shop", isPublic: false });
  state.single["launchclose:1"] = { projectId, enabled: true, delay: 24 };
  state.single["launch-preferences:1"] = { projectId, compact: true };

  // Fields: one the target lacks, with shared and own values, required, locked and with a default value.
  const component = { id: id(), name: "Component" };
  customFields.push(component);
  context.projectCustomFields[projectId] = [1, 2, 3, component.id];
  state.fieldFlags[component.id] = { singleSelect: true };
  state.sharedValues[component.id] = ["Cart", "Catalog"];
  state.projectValues[`1:${component.id}`] = ["Checkout"];
  const [cart, , checkout] = ["Cart", "Catalog", "Checkout"].map((name) => value(component.id, name));
  state.projectFieldFlags[`1:${component.id}`] = { required: true, locked: true, defaultCustomFieldValueId: cart };
  inProject("api/rs/cfschema", { key: "component", customFieldId: component.id });
  const tree = { id: id(), projectId, name: "Components", fields: [{ id: component.id }, { id: 2 }] };
  trees.push(tree);

  const layer = { id: id(), name: "Contract" };
  layers.push(layer);
  inProject("api/rs/testlayerschema", { key: "contract", testLayerId: layer.id });
  const role = { id: id(), name: "Automation engineer" };
  roles.push(role);
  inProject("api/rs/roleschema", { key: "owner", roleId: -1 });
  inProject("api/rs/roleschema", { key: "automated-by", roleId: role.id });
  inProject("api/rs/evschema", { key: "browser", envVarId: push("api/rs/ev", { name: "Browser" }) });

  inProject("api/rs/projectproperty", { name: "report.language", value: "en" });
  inProject("api/rs/cleanerschema", { status: "passed", target: "scenario", delay: 72 });
  inProject("api/rs/testcaseupdateschema", { field: "description", policy: "ALWAYS" });
  inProject("label", { name: "team" });
  inProject("labelValue", { name: "team", value: "payments" });
  const planned = inProject("api/rs/project/release-status", { code: "planned", category: "OPEN", color: "#00aaff", isActive: true, isSystem: false, translations: { en: "Planned" } });
  const open = inProject("api/rs/project/release-status", { code: "open", category: "OPEN", color: "#cccccc", isActive: true, isSystem: true, translations: {} });
  inProject("api/rs/project/release-workflow", { name: "Shop releases", isDefault: true, statuses: [planned, open] });

  const infrastructure = push("api/rs/category", { name: "Infrastructure", color: "#ff8800" });
  const flaky = inProject("api/rs/category", { name: "Slow backend", color: "#0088ff", description: "Timeouts of the shop" });
  const network = push("api/rs/categorymatcher", { name: "Connection refused", category: { id: infrastructure }, messageRegex: ".*ECONNREFUSED.*" });
  inProject("api/rs/categorymatcher", { name: "Timeouts", category: { id: flaky }, messageRegex: ".*timed out.*", traceRegex: ".*Client.*" });
  state.attached.category[projectId] = [infrastructure];
  state.attached.matcher[projectId] = [network];

  inProject("api/rs/issueschema", { key: "jira", integrationId: 1 });
  inProject("api/rs/integration/export", { integrationId: 1, disabled: false, projectKey: "SHOP", tcAql: 'tag = "smoke"', notificationEmail: null });
  inProject("api/rs/notification/webhook", { name: "Chat", endpoint: "https://chat.example.com/hook/secret-part", enabled: true, settings: { events: ["launch_closed"] } });

  const dashboard = inProject("api/rs/dashboard", { name: "Overview" });
  push("api/rs/widget", { dashboardId: dashboard, name: "Components map", type: "tc_tree_map", options: { treeId: tree.id, treeName: tree.name, tcRql: "automated = true" }, gridPos: { x: 0, y: 0, w: 6, h: 4 } });
  push("api/rs/widget", { dashboardId: dashboard, name: "One component", type: "launches", options: { launchRql: `cf[${component.id}] = "Cart"` }, gridPos: { x: 6, y: 0, w: 6, h: 4 } });

  const testers = push("api/rs/accessgroup", { name: "Shop testers" });
  const commenter = push("api/rs/permissionset", { name: "Commenter", permissions: ["project:read", "project:comment"] });
  state.groups[projectId] = [{ groupId: testers, permissionSetId: commenter }];
  state.collaborators[projectId] = [
    { username: "admin", permissionSetId: 2 },
    { username: "jane", permissionSetId: 1 },
    { username: "old.colleague", permissionSetId: 2 },
  ];

  const filter = (name: string, criteria: unknown[], more: Record<string, unknown> = {}) => inProject("api/rs/filter", { name, type: "TEST_CASE", shared: true, base: false, body: encodeCriteria(criteria), ...more });
  filter("Checkout of contract tests", [{ id: `cf.${component.id}`, type: "longArray", value: [checkout] }, { id: "layer", type: "longArray", value: [layer.id] }], { base: true });
  filter("One member", [{ id: "memberId.5", type: "longArray", value: [77] }]);
  filter("Private", [{ id: "name", type: "string", value: "mine" }], { shared: false });
}
