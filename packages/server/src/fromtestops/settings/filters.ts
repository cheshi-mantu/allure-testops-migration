import { gunzipSync } from "node:zlib";
import type { ToNamed } from "../../testops/client.js";
import { isAbsent, part, planKeyed, same, type PlannedAction, type ProjectCopy, type Section } from "./plan.js";

export interface SavedFilter {
  id: number;
  name: string;
  /** Base64 of a JSON list of criteria. */
  body?: string | null;
  /** Newer versions: base64 of a compressed JSON expression. */
  query?: string | null;
  shared?: boolean | null;
  base?: boolean | null;
}

interface Criterion {
  id: string;
  type?: string;
  value?: unknown;
}

/** The filter cannot be expressed in the target; the message says why. */
class NotPortable extends Error {}

const TYPES = { TEST_CASE: "filter of test cases", LAUNCH: "filter of launches", TEST_RESULT: "filter of test results" } as const;

/** Conditions of an AQL text that name entries by id: ids differ between instances. */
export function hasIds(aql: string): boolean {
  const text = aql.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  return /\b(?:cf|cfv|role)\s*\[\s*\d+\s*\]/i.test(text) || /\b(?:id|cfv|layer|tag|issue|member|status|workflow|category|defect|env|evv|job|release|namedEnvId|testCase|testCaseId|launch)\s*(?:=|!=|(?:not\s+)?in)\s*\[?\s*\d/i.test(text);
}

export function decodeBody(body: string): Criterion[] | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
    return Array.isArray(parsed) ? (parsed as Criterion[]) : null;
  } catch {
    return null;
  }
}

const encodeBody = (criteria: Criterion[]) => Buffer.from(JSON.stringify(criteria)).toString("base64");

function aqlOf(query: string): string | null {
  try {
    const bytes = Buffer.from(query, "base64");
    const parsed = JSON.parse((bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes, { maxOutputLength: 1_000_000 }) : bytes).toString("utf8")) as { type?: string; value?: unknown };
    return parsed.type === "aql" && typeof parsed.value === "string" ? parsed.value : null;
  } catch {
    return null;
  }
}

/** Translates the ids in saved filters by the names of what they stand for. */
class FilterTranslator {
  private readonly lists = new Map<string, Promise<ToNamed[]>>();

  constructor(private readonly copy: ProjectCopy) {}

  private list(side: "source" | "target", path: string): Promise<ToNamed[]> {
    const key = `${side}:${path}`;
    let list = this.lists.get(key);
    if (!list) {
      list = this.copy[side].all<ToNamed>(path);
      this.lists.set(key, list);
    }
    return list;
  }

  private async sourceName(path: string, id: number, what: string): Promise<string> {
    try {
      return (await this.copy.source.http.get<ToNamed>(`${path}/${id}`)).name;
    } catch (error) {
      throw isAbsent(error) ? new NotPortable(`it uses a ${what} that does not exist any more`) : error;
    }
  }

  private found(entry: ToNamed | undefined, what: string, name: string): number {
    if (!entry) {
      throw new NotPortable(`the ${what} "${name}" is not in the target`);
    }
    return entry.id;
  }

  private async translate(kind: string, id: number, resolve: boolean, fieldId: number | null): Promise<number> {
    const named = (list: ToNamed[], name: string) => list.find((entry) => entry.name === name) ?? list.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
    if (kind === "cfv") {
      const name = await this.sourceName("api/rs/cfv", id, "field value");
      return resolve ? this.found((await this.copy.target.suggestCustomFieldValues(fieldId!, name, 100)).find((value) => value.name === name), "field value", name) : id;
    }
    if (kind === "tag") {
      const name = await this.sourceName("api/rs/tag", id, "tag");
      return resolve ? this.found(named(await this.copy.target.all<ToNamed>("api/rs/tag/suggest", { query: name }, 1), name), "tag", name) : id;
    }
    const path = { layer: "api/rs/testlayer", status: "api/rs/status", workflow: "api/rs/workflow" }[kind];
    const what = kind === "category" ? "error category" : kind;
    const source = (await this.list("source", path ?? `api/rs/project/${this.copy.sourceId}/category`)).find((entry) => entry.id === id);
    if (!source) {
      throw new NotPortable(`it uses a ${what} that does not exist any more`);
    }
    return resolve ? this.found(named(await this.list("target", path ?? `api/rs/project/${this.copy.project()}/category`), source.name), what, source.name) : id;
  }

  private async criterion(entry: Criterion, resolve: boolean): Promise<Criterion> {
    const [kind, parameter] = entry.id.split(".") as [string, string | undefined];
    if (kind === "or" && Array.isArray(entry.value)) {
      return { ...entry, value: await this.criteria(entry.value as Criterion[], resolve) };
    }
    if ((kind === "aql" || kind === "testCaseAql") && typeof entry.value === "string") {
      if (hasIds(entry.value)) {
        throw new NotPortable("its AQL names entries of the source by id");
      }
      return entry;
    }
    if ((kind === "cf" || kind === "cfv") && parameter !== undefined) {
      const fields = await this.copy.sourceFields();
      const name = fields.find((field) => field.customField.id === Number(parameter))?.customField.name ?? (await this.sourceName("api/rs/cf", Number(parameter), "custom field"));
      const fieldId = resolve ? this.found((await this.copy.target.suggestCustomFields(name)).find((field) => field.name === name), "custom field", name) : null;
      const value = Array.isArray(entry.value) ? await this.ids("cfv", entry.value, resolve, fieldId) : entry.value;
      return { ...entry, id: `${kind}.${fieldId ?? parameter}`, value };
    }
    if (["layer", "status", "workflow", "category", "tag"].includes(kind) && Array.isArray(entry.value)) {
      return { ...entry, value: await this.ids(kind, entry.value, resolve, null) };
    }
    const numbers = (Array.isArray(entry.value) ? entry.value : [entry.value]).some((value) => typeof value === "number");
    const dates = /^(created|muted)(After|Before)$/.test(kind);
    if ((numbers && !dates) || (parameter !== undefined && Number(parameter) >= 0)) {
      throw new NotPortable(`its condition "${kind}" names entries of the source by id`);
    }
    return entry;
  }

  private async ids(kind: string, values: unknown[], resolve: boolean, fieldId: number | null): Promise<unknown[]> {
    const translated = [];
    for (const value of values) {
      translated.push(typeof value === "number" ? await this.translate(kind, value, resolve, fieldId) : value);
    }
    return translated;
  }

  async criteria(entries: Criterion[], resolve: boolean): Promise<Criterion[]> {
    const translated = [];
    for (const entry of entries) {
      translated.push(await this.criterion(entry, resolve));
    }
    return translated;
  }

  /** What to write to the target. With `resolve` off only checks that the filter can be translated. */
  async payload(filter: SavedFilter, resolve: boolean): Promise<{ body: string } | { query: string }> {
    if (filter.body) {
      const criteria = decodeBody(filter.body);
      if (!criteria) {
        throw new NotPortable("its conditions could not be read");
      }
      return { body: encodeBody(await this.criteria(criteria, resolve)) };
    }
    const aql = filter.query ? aqlOf(filter.query) : null;
    if (aql === null || hasIds(aql)) {
      throw new NotPortable(aql === null ? "its conditions have a form the tool cannot translate" : "its AQL names entries of the source by id");
    }
    return { query: filter.query! };
  }
}

const sameConditions = (payload: { body: string } | { query: string }, existing: SavedFilter) =>
  "body" in payload ? Boolean(existing.body) && same(decodeBody(payload.body), decodeBody(existing.body!)) : payload.query === existing.query;

async function planFilters(copy: ProjectCopy, type: keyof typeof TYPES): Promise<PlannedAction[]> {
  const translator = new FilterTranslator(copy);
  const path = "api/rs/filter";
  const target = await copy.targetList<SavedFilter>(() => path, (projectId) => ({ projectId, type }));
  const actions: PlannedAction[] = [];
  for (const filter of (await copy.sourceList<SavedFilter>(path, { projectId: copy.sourceId, type })).filter((entry) => entry.shared)) {
    const name = `${TYPES[type]} "${filter.name}"`;
    const existing = target.find((entry) => entry.shared && entry.name === filter.name);
    const setBase = (id: number) => copy.post(`${path}/base`, { filterId: id }, { projectId: copy.project() });
    try {
      await translator.payload(filter, false);
      const payload = existing ? await translator.payload(filter, true) : null;
      if (existing && payload && sameConditions(payload, existing) && (!filter.base || existing.base)) {
        actions.push({ kind: "same", name });
        continue;
      }
    } catch (error) {
      if (!(error instanceof NotPortable)) {
        throw error;
      }
      actions.push({ kind: "manual", name, detail: `create it by hand: ${error.message}` });
      continue;
    }
    actions.push({
      kind: existing ? "update" : "create",
      name,
      run: async () => {
        const payload = await translator.payload(filter, true);
        const id = existing ? existing.id : (await copy.post<SavedFilter>(path, { projectId: copy.project(), name: filter.name, type, shared: true, base: false, ...payload })).id;
        if (existing && !sameConditions(payload, existing)) {
          await copy.patch(`${path}/${id}`, payload);
        }
        if (filter.base) {
          await setBase(id);
        }
      },
    });
  }
  return actions;
}

/** Filters come last: the tags and field values they name appear in the target with the test cases. */
export const filters: Section = {
  key: "filters",
  finish: async (copy) => {
    const actions = [];
    for (const type of Object.keys(TYPES) as (keyof typeof TYPES)[]) {
      actions.push(...(await part(TYPES[type].replace("filter", "filters"), () => planFilters(copy, type))));
    }
    return actions;
  },
};

interface Widget {
  name: string;
  type: string;
  options?: (Record<string, unknown> & { treeId?: number | null; treeName?: string | null }) | null;
  gridPos?: Record<string, unknown> | null;
}

export const dashboards: Section = {
  key: "dashboards",
  plan: async (copy) => {
    const path = "api/rs/dashboard";
    const source = await copy.sourceList<ToNamed>(path, { projectId: copy.sourceId });
    const target = await copy.targetList<ToNamed>(() => path, (projectId) => ({ projectId }));
    const trees = await copy.sourceList<ToNamed>("api/rs/tree", { projectId: copy.sourceId });
    const actions: PlannedAction[] = [];
    if (copy.fresh) {
      // Also those with a name of the source: their widgets are the defaults, not the ones of the source.
      actions.push(...target.map((entry): PlannedAction => ({ kind: "remove", name: `dashboard "${entry.name}"`, detail: "default of a new project", run: () => copy.delete(`${path}/${entry.id}`) })));
    }
    for (const dashboard of source) {
      const name = `dashboard "${dashboard.name}"`;
      if (!copy.fresh && target.some((entry) => entry.name === dashboard.name)) {
        actions.push({ kind: "same", name, detail: "a dashboard with this name exists and is left as it is" });
        continue;
      }
      const widgets = await copy.sourceList<Widget>("api/rs/widget", { dashboardId: dashboard.id });
      const byId = widgets.filter((widget) => Object.values(widget.options ?? {}).some((value) => typeof value === "string" && hasIds(value)));
      if (byId.length > 0) {
        actions.push({ kind: "manual", name, detail: `check the AQL of its widgets ${byId.map((widget) => `"${widget.name}"`).join(", ")}: it names entries of the source by id` });
      }
      actions.push({
        kind: "create",
        name,
        detail: `${widgets.length} widget(s)`,
        run: async () => {
          const { id } = await copy.post<ToNamed>(path, { projectId: copy.project(), name: dashboard.name });
          const targetTrees = await copy.targetList<ToNamed>(() => "api/rs/tree", (projectId) => ({ projectId }));
          const failures: string[] = [];
          for (const widget of widgets) {
            const { treeId, ...options } = widget.options ?? {};
            const treeName = trees.find((tree) => tree.id === treeId)?.name;
            const targetTree = targetTrees.find((tree) => tree.name === treeName);
            if (treeId && !targetTree) {
              failures.push(`"${widget.name}": its tree ${treeName ? `"${treeName}" ` : ""}is not in the target project`);
              continue;
            }
            await copy
              .post("api/rs/widget", {
                dashboardId: id,
                name: widget.name,
                type: widget.type,
                ...(widget.options ? { options: { ...options, ...(targetTree ? { treeId: targetTree.id } : {}) } } : {}),
                ...(widget.gridPos ? { gridPos: widget.gridPos } : {}),
              })
              .catch((error: unknown) => failures.push(`"${widget.name}": ${error instanceof Error ? error.message : String(error)}`));
          }
          if (failures.length > 0) {
            throw new Error(`The dashboard was created without ${failures.length} of its ${widgets.length} widget(s). ${failures.join("; ")}. Add them by hand, or delete the dashboard in the target and run again.`);
          }
        },
      });
    }
    return actions;
  },
};
