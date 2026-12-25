import type { ToAccount, ToNamed, ToTree, ToWorkflowSchema } from "../../testops/client.js";
import { dashboards, filters, hasIds } from "./filters.js";
import type { GlobalRef } from "./globals.js";
import { differences, each, errorText, part, planKeyed, same, type Fields, type PlannedAction, type ProjectCopy, type Section, type SourceField } from "./plan.js";

const lower = (text: string | null | undefined) => (text ?? "").toLowerCase();
/** Fields without empty ones: the API takes no nulls in most of them. */
const filled = (fields: Fields): Fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined));

// ---------------------------------------------------------------- project

interface ReleaseStatus {
  id: number;
  code: string;
  category: string;
  color?: string | null;
  isActive?: boolean | null;
  isSystem?: boolean | null;
  translations?: Record<string, string> | null;
}
interface ReleaseWorkflow extends ToNamed {
  isDefault?: boolean | null;
  statuses?: { id: number; code?: string | null }[] | null;
}

/** Settings with one answer per project; which of them exist depends on the version. */
const PROJECT_SETTINGS = { launchclose: "closing of launches", launchlivedoc: "live documentation", "launch-preferences": "launch preferences", "user-display-mode": "how users are shown" };

async function planReleases(copy: ProjectCopy): Promise<PlannedAction[]> {
  const statusPath = "api/rs/project/release-status";
  const workflowPath = "api/rs/project/release-workflow";
  const byProject = (projectId: number) => ({ projectId });
  const allStatuses = (projectId: number) => ({ projectId, activeOnly: false });
  const statuses = await copy.sourceList<ReleaseStatus>(statusPath, allStatuses(copy.sourceId));
  const targetStatuses = () => copy.targetList<ReleaseStatus>(() => statusPath, allStatuses);
  const codes = new Map(statuses.map((status) => [status.id, status.code]));
  const statusFields = (status: ReleaseStatus) => ({ category: status.category, color: status.color, isActive: status.isActive ?? true, translations: status.translations ?? {} });
  const actions = planKeyed(copy, {
    what: "release status",
    source: statuses,
    target: await targetStatuses(),
    reload: targetStatuses,
    sourceKey: (status) => status.code,
    targetKey: (status) => status.code,
    sourceFields: statusFields,
    targetFields: statusFields,
    create: (status) => copy.post(statusPath, { projectId: copy.project(), code: status.code, ...filled(statusFields(status)) }),
    update: (status, existing) => copy.patch(`${statusPath}/${existing.id}`, filled(statusFields(status))),
    remove: (existing) => copy.delete(`${statusPath}/${existing.id}`),
    keep: (existing) => Boolean(existing.isSystem),
  });

  const workflows = await copy.sourceList<ReleaseWorkflow>(workflowPath, byProject(copy.sourceId));
  const targetWorkflows = () => copy.targetList<ReleaseWorkflow>(() => workflowPath, byProject);
  const codesOf = (workflow: ReleaseWorkflow) => (workflow.statuses ?? []).map((status) => status.code ?? codes.get(status.id) ?? String(status.id));
  const targetIds = async (workflow: ReleaseWorkflow) => {
    const present = await targetStatuses();
    return codesOf(workflow).map((code) => {
      const found = present.find((status) => status.code === code);
      if (!found) {
        throw new Error(`The release status "${code}" is not in the target project.`);
      }
      return found.id;
    });
  };
  const fields = (workflow: ReleaseWorkflow) => ({ statuses: codesOf(workflow), default: Boolean(workflow.isDefault) });
  const makeDefault = (id: number) => copy.post(`${workflowPath}/${id}/default`, {});
  actions.push(
    ...planKeyed(copy, {
      what: "release workflow",
      source: workflows,
      target: await targetWorkflows(),
      reload: targetWorkflows,
      sourceKey: (workflow) => workflow.name,
      targetKey: (workflow) => workflow.name,
      sourceFields: fields,
      targetFields: fields,
      create: async (workflow) => {
        const created = await copy.post<ToNamed>(workflowPath, { projectId: copy.project(), name: workflow.name, statuses: await targetIds(workflow) });
        if (workflow.isDefault) {
          await makeDefault(created.id);
        }
      },
      update: async (workflow, existing) => {
        await copy.patch(`${workflowPath}/${existing.id}`, { statuses: await targetIds(workflow) });
        if (workflow.isDefault && !existing.isDefault) {
          await makeDefault(existing.id);
        }
      },
      remove: (existing) => copy.delete(`${workflowPath}/${existing.id}`),
      keep: (existing) => Boolean(existing.isDefault) && !workflows.some((workflow) => workflow.isDefault),
    }),
  );
  // A default workflow can go once the new default is set, and a status once no workflow uses it.
  const rank = (action: PlannedAction) => (action.kind !== "remove" ? 0 : action.name.startsWith("release workflow") ? 1 : 2);
  return actions.sort((a, b) => rank(a) - rank(b));
}

/** Entries of a project with a key and a value, e.g. properties or cleanup rules. */
async function planValues<T extends { id: number }>(copy: ProjectCopy, o: { what: string; path: string; key: (entry: T) => string; keyFields: (entry: T) => Fields; fields: (entry: T) => Fields }): Promise<PlannedAction[]> {
  const target = () => copy.targetList<T>(() => o.path, (projectId) => ({ projectId }));
  return planKeyed(copy, {
    what: o.what,
    source: await copy.sourceList<T>(o.path, { projectId: copy.sourceId }),
    target: await target(),
    reload: target,
    sourceKey: o.key,
    targetKey: o.key,
    sourceFields: o.fields,
    targetFields: o.fields,
    create: (entry) => copy.post(o.path, { projectId: copy.project(), ...o.keyFields(entry), ...filled(o.fields(entry)) }),
    update: (entry, existing) => copy.patch(`${o.path}/${existing.id}`, o.fields(entry)),
  });
}

const project: Section = {
  key: "project",
  plan: async (copy) => {
    const actions = await part("description of the project", async () => {
      const read = (client: ProjectCopy["source"], id: number) => client.http.get<{ description?: string | null }>(`api/rs/project/${id}`);
      const wanted = (await read(copy.source, copy.sourceId)).description ?? "";
      const present = copy.targetId === null ? "" : ((await read(copy.target, copy.targetId)).description ?? "");
      return wanted === present || wanted === "" ? [{ kind: "same", name: "description of the project" }] : [{ kind: "update", name: "description of the project", run: () => copy.patch(`api/rs/project/${copy.project()}`, { description: wanted }) }];
    });
    actions.push(
      ...(await part("project properties", () =>
        planValues<{ id: number; name: string; value: string }>(copy, { what: "project property", path: "api/rs/projectproperty", key: (p) => p.name, keyFields: (p) => ({ name: p.name }), fields: (p) => ({ value: p.value }) }),
      )),
    );
    for (const [name, label] of Object.entries(PROJECT_SETTINGS)) {
      const path = `api/rs/projectsettings/${name}`;
      actions.push(
        ...(await part(label, async (): Promise<PlannedAction[]> => {
          const { projectId: _source, ...wanted } = await copy.source.http.get<Fields>(path, { projectId: copy.sourceId });
          const present = copy.targetId === null ? {} : await copy.target.http.get<Fields>(path, { projectId: copy.targetId });
          const different = differences(wanted, present);
          return different.length === 0
            ? [{ kind: "same", name: label }]
            : [{ kind: "update", name: label, detail: different.join(", "), run: () => copy.patch(path, { ...wanted, projectId: copy.project() }) }];
        })),
      );
    }
    actions.push(
      ...(await part("labels", async () => {
        const path = (projectId: number) => `api/rs/project/${projectId}/label`;
        const present = new Set((await copy.targetList<{ name: string }>(path)).map((label) => label.name));
        const planned: PlannedAction[] = [];
        for (const { name } of await copy.sourceList<{ name: string }>(path(copy.sourceId))) {
          const values = await copy.sourceList<{ value: string }>(`${path(copy.sourceId)}/value`, { name });
          const existing = present.has(name) ? await copy.targetList<{ value: string }>((projectId) => `${path(projectId)}/value`, () => ({ name })) : [];
          const missing = values.filter((entry) => !existing.some((other) => other.value === entry.value));
          if (present.has(name) && missing.length === 0) {
            planned.push({ kind: "same", name: `label "${name}"` });
            continue;
          }
          planned.push({
            kind: present.has(name) ? "update" : "create",
            name: `label "${name}"`,
            detail: missing.length > 0 ? `${missing.length} value(s)` : undefined,
            run: async () => {
              if (!present.has(name)) {
                await copy.post(path(copy.project()), { name });
              }
              await each(missing, ({ value }) => copy.post(`${path(copy.project())}/value`, { name, value }), "values");
            },
          });
        }
        return planned;
      })),
      ...(await part("release statuses and workflows", () => planReleases(copy))),
      ...(await part("cleanup rules", () =>
        planValues<{ id: number; status: string; target: string; delay?: number | null }>(copy, {
          what: "cleanup rule",
          path: "api/rs/cleanerschema",
          key: (rule) => `${rule.target}/${rule.status}`,
          keyFields: (rule) => ({ status: rule.status, target: rule.target }),
          fields: (rule) => ({ delay: rule.delay ?? null }),
        }),
      )),
      ...(await part("rules for updating test cases from results", () =>
        planValues<{ id: number; field: string; policy: string }>(copy, { what: "update rule", path: "api/rs/testcaseupdateschema", key: (rule) => rule.field, keyFields: (rule) => ({ field: rule.field }), fields: (rule) => ({ policy: rule.policy }) }),
      )),
    );
    return actions;
  },
};

// ---------------------------------------------------------------- mappings of result keys

type Schema = { id: number; key: string } & Record<string, unknown>;

/** A mapping of keys in results to entries of the instance, matched by the names of the entries. */
async function planMapping(copy: ProjectCopy, o: { what: string; path: string; ref: string; idField: string; resolve: (name: string) => Promise<GlobalRef>; link?: boolean }): Promise<PlannedAction[]> {
  const nameOf = (schema: Schema) => (schema[o.ref] as ToNamed | null | undefined)?.name ?? "";
  const target = () => copy.targetList<Schema>(() => o.path, (projectId) => ({ projectId }));
  const source = (await copy.sourceList<Schema>(o.path, { projectId: copy.sourceId })).filter((schema) => nameOf(schema) !== "");
  const refs = new Map<string, GlobalRef>();
  for (const name of new Set(source.map(nameOf))) {
    refs.set(name, await o.resolve(name));
  }
  const idOf = async (schema: Schema) => {
    const id = refs.get(nameOf(schema))!.id();
    if (o.link) {
      await copy.link(id);
    }
    return id;
  };
  const fields = (schema: Schema) => ({ [o.ref]: lower(nameOf(schema)) });
  return planKeyed(copy, {
    what: o.what,
    source,
    target: await target(),
    reload: target,
    sourceKey: (schema) => schema.key,
    targetKey: (schema) => schema.key,
    sourceFields: fields,
    targetFields: fields,
    create: async (schema) => copy.post(o.path, { projectId: copy.project(), key: schema.key, [o.idField]: await idOf(schema) }),
    update: async (schema, existing) => copy.patch(`${o.path}/${existing.id}`, { [o.idField]: await idOf(schema) }),
    remove: (existing) => copy.delete(`${o.path}/${existing.id}`),
  });
}

const environments: Section = {
  key: "environments",
  plan: (copy) => planMapping(copy, { what: "environment key", path: "api/rs/evschema", ref: "envVar", idField: "envVarId", resolve: (name) => copy.globals.need("envVar", name) }),
};
const testLayers: Section = {
  key: "testLayers",
  plan: (copy) => planMapping(copy, { what: "layer key", path: "api/rs/testlayerschema", ref: "testLayer", idField: "testLayerId", resolve: (name) => copy.globals.need("layer", name) }),
};
const roles: Section = {
  key: "roles",
  plan: (copy) => planMapping(copy, { what: "role key", path: "api/rs/roleschema", ref: "role", idField: "roleId", resolve: (name) => copy.globals.need("role", name) }),
};

// ---------------------------------------------------------------- custom fields and trees

/** Values are listed 1000 at a time: fields may have many thousands. */
const values = (client: ProjectCopy["source"], path: string, customFieldId: number, global?: boolean) =>
  client.all<ToNamed>(path, { customFieldId, ...(global === undefined ? {} : { global }) }, undefined, 1000).then((list) => list.map((value) => value.name));

async function planField(copy: ProjectCopy, field: SourceField, present: SourceField | undefined): Promise<PlannedAction> {
  const { id, name } = field.customField;
  const ref = await copy.customField(name);
  const sourcePath = `api/rs/project/${copy.sourceId}/cfv`;
  const shared = await values(copy.source, sourcePath, id, true);
  const own = await values(copy.source, sourcePath, id, false);
  const targetShared = new Set(ref.missing ? [] : await values(copy.target, "api/rs/cfv", ref.id(), true));
  const inProject = new Set(present ? await values(copy.target, `api/rs/project/${copy.project()}/cfv`, present.customField.id) : []);
  const addToProject = (value: string) => copy.post(`api/rs/project/${copy.project()}/cfv`, { name: value, customField: { id: ref.id() } });

  const missingShared = shared.filter((value) => !targetShared.has(value) && !inProject.has(value));
  if (missingShared.length > 0) {
    copy.globals.plan({
      kind: "create",
      name: `shared values of custom field "${name}"`,
      detail: `${missingShared.length} value(s)`,
      run: async () => {
        const refused: string[] = [];
        await each(missingShared, (value) => copy.post("api/rs/cfv", { name: value, global: true, customField: { id: ref.id() } }).catch(() => refused.push(value)), "values");
        if (refused.length > 0) {
          // The target has the value for some projects only: the project gets it, other projects stay as they are.
          await copy.link(ref.id());
          await each(refused, addToProject, "values");
        }
      },
    });
  }
  const missingOwn = own.filter((value) => !targetShared.has(value) && !inProject.has(value));
  if (present && missingOwn.length === 0) {
    return { kind: "same", name: `custom field "${name}"` };
  }
  return {
    kind: present ? "update" : "create",
    name: `custom field "${name}"`,
    detail: [present ? "" : "added to the project", missingOwn.length > 0 ? `${missingOwn.length} value(s)` : ""].filter(Boolean).join(", "),
    run: async () => {
      await copy.link(ref.id());
      await each(missingOwn, addToProject, "values");
    },
  };
}

/**
 * Required, locked and default value are set after the test cases: a default would fill cases that
 * have no value in the source, and a locked field takes no new values.
 */
async function planFlags(copy: ProjectCopy, field: SourceField, present: SourceField | undefined): Promise<PlannedAction> {
  const { name } = field.customField;
  const action = `flags of custom field "${name}"`;
  const wantedDefault = field.defaultCustomFieldValueId ? (await copy.source.http.get<ToNamed>(`api/rs/cfv/${field.defaultCustomFieldValueId}`)).name : null;
  const presentDefault = present?.defaultCustomFieldValueId ? (await copy.target.http.get<ToNamed>(`api/rs/cfv/${present.defaultCustomFieldValueId}`)).name : null;
  const wanted = { required: Boolean(field.required), locked: Boolean(field.locked) };
  const changes: Fields = {};
  const byHand: string[] = [];
  for (const flag of ["required", "locked"] as const) {
    if (wanted[flag] === Boolean(present?.[flag])) {
      continue;
    }
    if (!wanted[flag] && present?.customField[flag]) {
      byHand.push(`it is ${flag} in all projects of the target, but not in the source`);
    } else {
      changes[flag] = wanted[flag];
    }
  }
  if (wantedDefault === null && presentDefault !== null) {
    byHand.push("it has a default value the source does not have");
  }
  const newDefault = wantedDefault !== null && wantedDefault !== presentDefault ? wantedDefault : null;
  const parts = [...Object.entries(changes).map(([flag, on]) => (on ? flag : `not ${flag}`)), ...(newDefault === null ? [] : [`default value "${newDefault}"`])];
  if (parts.length === 0) {
    return byHand.length > 0 ? { kind: "manual", name: `custom field "${name}"`, detail: byHand.join("; ") } : { kind: "same", name: action };
  }
  return {
    kind: "update",
    name: action,
    detail: [...parts, ...byHand].join(", "),
    run: async () => {
      const id = (await copy.customField(name)).id();
      const path = `api/rs/project/${copy.project()}/cf/${id}`;
      if (newDefault !== null) {
        const found = (await copy.targetList<ToNamed>((projectId) => `api/rs/project/${projectId}/cfv`, () => ({ customFieldId: id, query: newDefault }))).find((value) => value.name === newDefault);
        if (!found) {
          throw new Error(`The default value "${newDefault}" is not in the target project.`);
        }
        changes.defaultCustomFieldValueId = found.id;
      }
      await copy.patch(path, changes);
    },
  };
}

const customFields: Section = {
  key: "customFields",
  plan: async (copy) => {
    const target = await copy.targetList<SourceField>((projectId) => `api/rs/project/${projectId}/cf`);
    const actions: PlannedAction[] = [];
    for (const field of await copy.sourceFields()) {
      const present = target.find((entry) => entry.customField.name === field.customField.name);
      actions.push(...(await part(`custom field "${field.customField.name}"`, async () => [await planField(copy, field, present)])));
    }
    actions.push(
      ...(await part("mapping of labels to custom fields", () =>
        planMapping(copy, { what: "label key", path: "api/rs/cfschema", ref: "customField", idField: "customFieldId", resolve: (name) => copy.customField(name), link: true }),
      )),
    );
    return actions;
  },
  finish: async (copy) => {
    const source = await copy.sourceFields();
    const target = await copy.targetList<SourceField>((projectId) => `api/rs/project/${projectId}/cf`);
    const actions: PlannedAction[] = [];
    for (const field of source) {
      const present = target.find((entry) => entry.customField.name === field.customField.name);
      actions.push(...(await part(`custom field "${field.customField.name}"`, async () => [await planFlags(copy, field, present)])));
    }
    if (copy.fresh) {
      const trees = await copy.targetList<ToTree>(() => "api/rs/tree", (projectId) => ({ projectId }));
      for (const { customField } of target.filter((entry) => !source.some((field) => field.customField.name === entry.customField.name))) {
        const name = `custom field "${customField.name}"`;
        const users = trees.filter((tree) => (tree.fields ?? []).some((field) => field.id === customField.id));
        actions.push(
          users.length > 0
            ? { kind: "manual", name, detail: `a default of a new project the source does not have; remove it by hand if you do not need it: ${users.length === 1 ? "the tree" : "the trees"} ${users.map((tree) => `"${tree.name}"`).join(", ")} use it` }
            : { kind: "remove", name, detail: "default of a new project, not in the source", run: () => copy.delete("api/rs/cfproject/remove", { customFieldId: customField.id, projectId: copy.project() }) },
        );
      }
    }
    return actions;
  },
};

const trees: Section = {
  key: "trees",
  plan: async (copy) => {
    const path = "api/rs/tree";
    const names = new Map((await copy.sourceFields()).map((field) => [field.customField.id, field.customField.name]));
    const targetNames = new Map((await copy.targetList<SourceField>((projectId) => `api/rs/project/${projectId}/cf`)).map((field) => [field.customField.id, field.customField.name]));
    const target = () => copy.targetList<ToTree>(() => path, (projectId) => ({ projectId }));
    const all = await copy.sourceList<ToTree>(path, { projectId: copy.sourceId });
    const fieldsOf = (tree: ToTree, known: Map<number, string>) => (tree.fields ?? []).map((field) => field.name ?? known.get(field.id) ?? null);
    const readable = all.filter((tree) => fieldsOf(tree, names).every(Boolean));
    const refs = new Map<string, GlobalRef>();
    for (const name of new Set(readable.flatMap((tree) => fieldsOf(tree, names) as string[]))) {
      refs.set(name, await copy.customField(name));
    }
    const ids = async (tree: ToTree) => {
      const fields = [];
      for (const name of fieldsOf(tree, names)) {
        const id = refs.get(name!)!.id();
        await copy.link(id);
        fields.push({ id });
      }
      return fields;
    };
    return [
      ...all.filter((tree) => !readable.includes(tree)).map((tree): PlannedAction => ({ kind: "manual", name: `tree "${tree.name}"`, detail: "create it by hand: some of its custom fields are not in the source project" })),
      ...planKeyed(copy, {
        what: "tree",
        source: readable,
        target: await target(),
        reload: target,
        sourceKey: (tree) => tree.name,
        targetKey: (tree) => tree.name,
        sourceFields: (tree) => ({ fields: fieldsOf(tree, names) }),
        targetFields: (tree) => ({ fields: fieldsOf(tree, targetNames) }),
        create: async (tree) => copy.post(path, { projectId: copy.project(), name: tree.name, fields: await ids(tree) }),
        update: async (tree, existing) => copy.patch(`${path}/${existing.id}`, { fields: await ids(tree) }),
        remove: (existing) => copy.delete(`${path}/${existing.id}`),
      }),
    ];
  },
};

const workflows: Section = {
  key: "workflows",
  plan: async (copy) => {
    const target = copy.targetId === null ? [] : await copy.target.workflowSchemas(copy.targetId);
    const actions: PlannedAction[] = [];
    for (const schema of await copy.source.workflowSchemas(copy.sourceId)) {
      const name = `workflow of ${schema.type.toLowerCase()} test cases`;
      // Creates or completes the workflow and logs it; on a dry run only logs.
      const workflow = await copy.workflows.ensure(schema.workflow.name);
      const existing = target.find((entry: ToWorkflowSchema) => lower(entry.type) === lower(schema.type));
      if (!workflow) {
        actions.push({ kind: "manual", name, detail: `the workflow "${schema.workflow.name}" could not be created in the target, the log says why` });
      } else if (existing && lower(existing.workflow.name) === lower(workflow.name)) {
        actions.push({ kind: "same", name });
      } else {
        actions.push({
          kind: existing ? "update" : "create",
          name,
          detail: `"${workflow.name}"`,
          run: () => (existing ? copy.target.setWorkflowSchema(existing.id, workflow.id) : copy.target.createWorkflowSchema(copy.project(), workflow.id, schema.type)),
        });
      }
    }
    return actions;
  },
};

// ---------------------------------------------------------------- error categories

interface Category extends ToNamed {
  projectId?: number | null;
  color?: string | null;
  description?: string | null;
}
interface Matcher extends ToNamed {
  projectId?: number | null;
  category: Category;
  messageRegex?: string | null;
  traceRegex?: string | null;
}

const categories: Section = {
  key: "categories",
  plan: async (copy) => {
    const actions: PlannedAction[] = [];
    const path = (projectId: number) => `api/rs/project/${projectId}/category`;
    const matcherPath = (projectId: number) => `api/rs/project/${projectId}/categorymatcher`;
    const target = await copy.targetList<Category>(path);
    const body = (category: Category) => filled({ name: category.name, color: category.color || "#9e9e9e", description: category.description });
    const sharedRef = (category: Category) => copy.globals.need("category", category.name, () => body(category));
    /** Ids in the target of the categories of the project, by id in the source. */
    const ids = new Map<number, () => number>();
    for (const category of await copy.sourceList<Category>(path(copy.sourceId))) {
      const name = `category "${category.name}"`;
      const shared = category.projectId === null || category.projectId === undefined;
      const existing = target.find((entry) => entry.name === category.name);
      if (existing) {
        ids.set(category.id, () => existing.id);
        actions.push({ kind: "same", name });
        continue;
      }
      const ref = shared ? await sharedRef(category) : null;
      let created: number | null = null;
      ids.set(category.id, () => {
        const id = ref ? ref.id() : created;
        if (id === null) {
          throw new Error(`The category "${category.name}" was not created.`);
        }
        return id;
      });
      actions.push({
        kind: "create",
        name,
        run: async () => {
          if (ref) {
            await copy.post(path(copy.project()), { categoryId: ref.id() });
          } else {
            created = (await copy.post<ToNamed>("api/rs/category", { projectId: copy.project(), ...body(category) })).id;
          }
        },
      });
    }
    const targetMatchers = await copy.targetList<Matcher>(matcherPath);
    for (const matcher of await copy.sourceList<Matcher>(matcherPath(copy.sourceId))) {
      const name = `rule "${matcher.name}"`;
      if (targetMatchers.some((entry) => entry.name === matcher.name)) {
        actions.push({ kind: "same", name, detail: "a rule with this name exists and is left as it is" });
        continue;
      }
      const shared = matcher.projectId === null || matcher.projectId === undefined;
      const regexes = filled({ messageRegex: matcher.messageRegex, traceRegex: matcher.traceRegex });
      const categoryShared = matcher.category.projectId === null || matcher.category.projectId === undefined;
      const categoryRef = shared || (!ids.has(matcher.category.id) && categoryShared) ? await sharedRef(matcher.category) : null;
      const categoryId = () => categoryRef?.id() ?? ids.get(matcher.category.id)?.() ?? Number.NaN;
      const ref = shared ? await copy.globals.need("categoryMatcher", matcher.name, () => ({ name: matcher.name, category: { id: categoryId() }, ...regexes })) : null;
      actions.push({
        kind: "create",
        name,
        run: () => (ref ? copy.post(matcherPath(copy.project()), { matcherId: ref.id() }) : copy.post("api/rs/categorymatcher", { projectId: copy.project(), name: matcher.name, category: { id: categoryId() }, ...regexes })),
      });
    }
    return actions;
  },
};

// ---------------------------------------------------------------- integrations and webhooks

interface ProjectIntegration extends ToNamed {
  disabled?: boolean | null;
  settings?: Fields | null;
}
interface IntegrationExport extends Fields {
  id: number;
  tcAql?: string | null;
  launchAql?: string | null;
}
const EXPORT_FIELDS = ["disabled", "disableTcCreate", "disableLaunchSync", "projectKey", "tcAql", "launchAql", "syncDelaySec", "notificationEmail", "settings"];

const integrations: Section = {
  key: "integrations",
  plan: async (copy) => {
    const path = (projectId: number) => `api/rs/integration/project/${projectId}`;
    const source = await copy.sourceList<ProjectIntegration>(path(copy.sourceId));
    const target = await copy.targetList<ProjectIntegration>(path);
    const mapped = source.filter((integration) => copy.integrations.has(integration.id));
    const names = new Map(source.map((integration) => [integration.id, integration.name]));
    const actions: PlannedAction[] = source
      .filter((integration) => !mapped.includes(integration))
      .map((integration) => ({ kind: "manual", name: `integration "${integration.name}"`, detail: "no integration of the target is chosen for it on the Projects step" }));
    const fields = (integration: ProjectIntegration) => ({ settings: integration.settings ?? {}, disabled: Boolean(integration.disabled) });
    for (const integration of mapped) {
      const id = copy.integrations.get(integration.id)!;
      const name = `integration "${integration.name}"`;
      const existing = target.find((entry) => entry.id === id);
      if (existing && same(fields(integration), fields(existing))) {
        actions.push({ kind: "same", name });
        continue;
      }
      actions.push({
        kind: existing ? "update" : "create",
        name,
        detail: "check its credentials in the target project: they cannot be copied",
        run: async () => {
          if (!existing) {
            await copy.post("api/rs/integration/project", { projectId: copy.project(), integrationId: id, settings: integration.settings ?? {} });
          }
          if (existing || integration.disabled) {
            await copy.patch(`api/rs/integration/${id}/project/${copy.project()}`, fields(integration));
          }
        },
      });
    }

    for (const [what, schemaPath] of [["issue key", "api/rs/issueschema"], ["test key", "api/rs/testkeyschema"]] as const) {
      actions.push(
        ...(await part(`mapping of ${what}s`, async () => {
          type KeySchema = { id: number; key: string; integrationId: number };
          const list = () => copy.targetList<KeySchema>(() => schemaPath, (projectId) => ({ projectId }));
          const schemas = await copy.sourceList<KeySchema>(schemaPath, { projectId: copy.sourceId });
          const integrationId = (schema: KeySchema) => copy.integrations.get(schema.integrationId);
          return [
            ...schemas
              .filter((schema) => integrationId(schema) === undefined)
              .map((schema): PlannedAction => ({ kind: "manual", name: `${what} "${schema.key}"`, detail: `no integration of the target is chosen for "${names.get(schema.integrationId) ?? `#${schema.integrationId}`}" on the Projects step` })),
            ...planKeyed(copy, {
              what,
              source: schemas.filter((schema) => integrationId(schema) !== undefined),
              target: await list(),
              reload: list,
              sourceKey: (schema) => schema.key,
              targetKey: (schema) => schema.key,
              sourceFields: (schema) => ({ integration: integrationId(schema) }),
              targetFields: (schema) => ({ integration: schema.integrationId }),
              create: (schema) => copy.post(schemaPath, { projectId: copy.project(), key: schema.key, integrationId: integrationId(schema) }),
              update: (schema, existing) => copy.patch(`${schemaPath}/${existing.id}`, { integrationId: integrationId(schema) }),
              remove: (existing) => copy.delete(`${schemaPath}/${existing.id}`),
            }),
          ];
        })),
      );
    }

    for (const integration of mapped) {
      const id = copy.integrations.get(integration.id)!;
      const exportPath = "api/rs/integration/export";
      actions.push(
        ...(await part(`export to "${integration.name}"`, async () => {
          const present = await copy.targetList<IntegrationExport>(() => exportPath, (projectId) => ({ integrationId: id, projectId }));
          const pick = (entry: IntegrationExport) => Object.fromEntries(EXPORT_FIELDS.map((key) => [key, entry[key] ?? null]));
          return (await copy.sourceList<IntegrationExport>(exportPath, { integrationId: integration.id, projectId: copy.sourceId })).flatMap((entry, index): PlannedAction[] => {
            const existing = present[index];
            const name = `export to "${integration.name}"${index > 0 ? ` #${index + 1}` : ""}`;
            const byId = [entry.tcAql, entry.launchAql].some((aql) => aql && hasIds(aql));
            const check: PlannedAction[] = byId ? [{ kind: "manual", name, detail: "check its AQL: it names entries of the source by id" }] : [];
            if (existing && same(pick(entry), pick(existing))) {
              return [{ kind: "same", name }, ...check];
            }
            return [
              existing
                ? { kind: "update", name, detail: differences(pick(entry), pick(existing)).join(", "), run: () => copy.patch(`${exportPath}/${existing.id}`, filled(pick(entry))) }
                : { kind: "create", name, run: () => copy.post(exportPath, { integrationId: id, projectId: copy.project(), ...filled(pick(entry)) }) },
              ...check,
            ];
          });
        })),
      );
    }
    return actions;
  },
};

const webhooks: Section = {
  key: "webhooks",
  plan: async (copy) => {
    type Webhook = ToNamed & { endpoint: string; enabled?: boolean | null; settings?: Fields | null };
    const path = "api/rs/notification/webhook";
    const target = await copy.targetList<Webhook>(() => path, (projectId) => ({ projectId }));
    return (await copy.sourceList<Webhook>(path, { projectId: copy.sourceId })).map((webhook): PlannedAction => {
      const name = `webhook "${webhook.name}"`;
      if (target.some((entry) => entry.name === webhook.name)) {
        return { kind: "same", name, detail: "a webhook with this name exists and is left as it is" };
      }
      return {
        kind: "create",
        name,
        detail: "turned off: check its address and headers in the target, then turn it on",
        run: async () => {
          const created = await copy.post<Webhook>(path, { projectId: copy.project(), name: webhook.name, endpoint: webhook.endpoint, ...filled({ settings: webhook.settings }) });
          if (created.enabled !== false) {
            await copy.post(`${path}/${created.id}/disable`, {}).catch((error: unknown) => {
              throw new Error(`It was created but could not be turned off, so it may send events: ${errorText(error)}`);
            });
          }
        },
      };
    });
  },
};

// ---------------------------------------------------------------- access

const access: Section = {
  key: "access",
  plan: async (copy) => {
    type GroupAccess = { group: ToNamed; permissionSetId: number; permissionSetName?: string | null };
    type UserAccess = { username: string; permissionSetId: number; permissionSetName?: string | null };
    const path = (projectId: number) => `api/rs/project/access/${projectId}`;
    const sets = new Map((await copy.sourceList<ToNamed & { permissions?: string[] | null }>("api/rs/permissionset")).map((set) => [set.id, set]));
    const targetSets = new Map((await copy.target.all<ToNamed>("api/rs/permissionset")).map((set) => [set.id, set.name]));
    const setRef = async (id: number) => {
      const set = sets.get(id);
      if (!set) {
        throw new Error(`permission set #${id} is not in the list of the source`);
      }
      return copy.globals.need("permissionSet", set.name, () => ({ name: set.name, permissions: set.permissions ?? [] }));
    };

    const actions = await part("visibility of the project", async (): Promise<PlannedAction[]> => {
      const read = async (client: ProjectCopy["source"], id: number) => (await client.http.get<{ isPublic?: boolean | null }>(`api/rs/project/${id}`)).isPublic;
      const wanted = await read(copy.source, copy.sourceId);
      const present = copy.targetId === null ? undefined : await read(copy.target, copy.targetId);
      return typeof wanted !== "boolean" || wanted === present
        ? [{ kind: "same", name: "visibility of the project" }]
        : [{ kind: "update", name: "visibility of the project", detail: wanted ? "public" : "private", run: () => copy.patch(`api/rs/project/${copy.project()}`, { isPublic: wanted }) }];
    });

    const targetGroups = await copy.targetList<GroupAccess>((projectId) => `${path(projectId)}/group`);
    for (const entry of await copy.sourceList<GroupAccess>(`${path(copy.sourceId)}/group`)) {
      const name = `group "${entry.group.name}"`;
      const set = await setRef(entry.permissionSetId);
      const existing = targetGroups.find((candidate) => lower(candidate.group.name) === lower(entry.group.name));
      if (existing && lower(targetSets.get(existing.permissionSetId)) === lower(set.name)) {
        actions.push({ kind: "same", name });
        continue;
      }
      const group = await copy.globals.need("group", entry.group.name);
      if (group.missing) {
        actions.push({ kind: "manual", name, detail: "add its members in the target: a group is created without them" });
      }
      actions.push({
        kind: existing ? "update" : "create",
        name,
        detail: `permission set "${set.name}"`,
        run: () => copy.post(`${path(copy.project())}/group`, { groups: [{ groupId: group.id(), permissionSetId: set.id() }] }),
      });
    }

    const known = new Map((await copy.target.all<ToAccount>("api/uaa/account", {}, undefined, 500)).map((account) => [account.username.toLowerCase(), account.username]));
    const targetUsers = await copy.targetList<UserAccess>((projectId) => `${path(projectId)}/collaborator`);
    for (const entry of await copy.sourceList<UserAccess>(`${path(copy.sourceId)}/collaborator`)) {
      const name = `user "${entry.username}"`;
      const username = known.get(entry.username.toLowerCase());
      if (!username) {
        actions.push({ kind: "manual", name, detail: "create the user in the target and run again, or give access by hand" });
        continue;
      }
      if (lower(username) === lower(copy.me)) {
        actions.push({ kind: "same", name, detail: "the owner of the API token keeps the access they have" });
        continue;
      }
      const set = await setRef(entry.permissionSetId);
      const existing = targetUsers.find((candidate) => lower(candidate.username) === lower(username));
      if (existing && lower(targetSets.get(existing.permissionSetId)) === lower(set.name)) {
        actions.push({ kind: "same", name });
        continue;
      }
      actions.push({
        kind: existing ? "update" : "create",
        name,
        detail: `permission set "${set.name}"`,
        run: () => copy.post(`${path(copy.project())}/collaborator`, { collaborators: [{ username, permissionSetId: set.id() }] }),
      });
    }
    return actions;
  },
};

export const SECTIONS: Section[] = [project, customFields, trees, workflows, environments, testLayers, roles, categories, integrations, webhooks, dashboards, access, filters];
