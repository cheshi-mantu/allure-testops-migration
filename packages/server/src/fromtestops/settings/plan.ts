import type { SettingsSectionKey } from "@atm/shared";
import { HttpError, type Query } from "../../http/httpClient.js";
import type { TestOpsClient } from "../../testops/client.js";
import type { WorkflowCloner } from "../workflows.js";
import type { Globals, GlobalRef } from "./globals.js";

export type ActionKind = "create" | "update" | "remove" | "same" | "manual";

/** One change of the target, planned before anything is written, so a dry run lists what a run does. */
export interface PlannedAction {
  kind: ActionKind;
  /** What it is about, e.g. `tree "Features"`. */
  name: string;
  detail?: string;
  /** Absent for "same" and "manual". */
  run?: () => Promise<unknown>;
}

export interface Section {
  key: SettingsSectionKey;
  /** What is written before the test cases. */
  plan?(copy: ProjectCopy): Promise<PlannedAction[]>;
  /** What has to wait until the test cases are migrated. */
  finish?(copy: ProjectCopy): Promise<PlannedAction[]>;
}

export type Fields = Record<string, unknown>;

export interface SourceField {
  required?: boolean | null;
  locked?: boolean | null;
  singleSelect?: boolean | null;
  defaultCustomFieldValueId?: number | null;
  /** The flags here hold in every project. */
  customField: { id: number; name: string; required?: boolean | null; locked?: boolean | null; singleSelect?: boolean | null };
}

/** The pair of projects being copied, with what several sections need. */
export class ProjectCopy {
  private fields: Promise<SourceField[]> | null = null;
  private linked: Promise<Set<number>> | null = null;

  constructor(
    readonly source: TestOpsClient,
    readonly target: TestOpsClient,
    readonly sourceId: number,
    /** Null on a dry run for a project that does not exist yet. */
    readonly targetId: number | null,
    /** The run created the target project: defaults the source does not have are removed. */
    readonly fresh: boolean,
    readonly globals: Globals,
    readonly workflows: WorkflowCloner,
    /** Integration of the source -> integration of the target, as chosen by the user. */
    readonly integrations: Map<number, number>,
    /** Owner of the target token. */
    readonly me: string,
  ) {}

  project(): number {
    if (this.targetId === null) {
      throw new Error("The target project does not exist.");
    }
    return this.targetId;
  }

  sourceList<T>(path: string, query: Query = {}): Promise<T[]> {
    return this.source.all<T>(path, query, undefined, 500);
  }

  /** Empty for a project that does not exist yet. */
  async targetList<T>(path: (project: number) => string, query: (project: number) => Query = () => ({})): Promise<T[]> {
    return this.targetId === null ? [] : this.target.all<T>(path(this.targetId), query(this.targetId), undefined, 500);
  }

  post<T = unknown>(path: string, body: unknown, query?: Query): Promise<T> {
    return this.target.http.json<T>("POST", path, { body, query });
  }

  patch<T = unknown>(path: string, body: unknown): Promise<T> {
    return this.target.http.json<T>("PATCH", path, { body });
  }

  delete(path: string, query?: Query): Promise<unknown> {
    return this.target.http.json("DELETE", path, { query });
  }

  sourceFields(): Promise<SourceField[]> {
    return (this.fields ??= this.sourceList<SourceField>(`api/rs/project/${this.sourceId}/cf`));
  }

  /** The field of the target with this name, created like the one of the source when missing. */
  async customField(name: string): Promise<GlobalRef> {
    const field = (await this.sourceFields()).find((entry) => entry.customField.name === name);
    const singleSelect = field?.customField.singleSelect ?? field?.singleSelect;
    return this.globals.need("customField", name, () => ({ name, ...(typeof singleSelect === "boolean" ? { singleSelect } : {}) }));
  }

  /** Adds a field to the target project unless it is there. */
  async link(fieldId: number): Promise<void> {
    this.linked ??= this.target.projectCustomFields(this.project()).then((fields) => new Set(fields.map((field) => field.id)));
    const linked = await this.linked;
    if (!linked.has(fieldId)) {
      await this.target.addCustomFieldsToProject(this.project(), [fieldId]);
      linked.add(fieldId);
    }
  }
}

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]))
      : (value ?? null);

/** Equal whatever the order of keys; a missing value equals null. */
export const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

export function differences(want: Fields, have: Fields): string[] {
  return Object.keys(want).filter((key) => !same(want[key], have[key]));
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The version of Allure TestOps does not have the endpoint. */
export const isAbsent = (error: unknown) => error instanceof HttpError && !error.notApi && (error.status === 404 || error.status === 405);

/** Runs one part of a section, so that a part that cannot be read does not take the others with it. */
export async function part(name: string, plan: () => Promise<PlannedAction[]>): Promise<PlannedAction[]> {
  try {
    return await plan();
  } catch (error) {
    return [{ kind: "manual", name, detail: isAbsent(error) ? "one of the two Allure TestOps versions does not have it" : `could not be read: ${errorText(error)}` }];
  }
}

/** Creates missing entries, updates different ones, and removes the defaults of a project the run created. */
export function planKeyed<S, T>(
  copy: ProjectCopy,
  o: {
    what: string;
    source: S[];
    target: T[];
    sourceKey: (s: S) => string;
    targetKey: (t: T) => string;
    /** What is compared; names instead of ids, which differ between instances. */
    sourceFields: (s: S) => Fields;
    targetFields: (t: T) => Fields;
    create: (s: S) => Promise<unknown>;
    update?: (s: S, t: T) => Promise<unknown>;
    remove?: (t: T) => Promise<unknown>;
    keep?: (t: T) => boolean;
    /** Reads the target again after a failed creation: Allure TestOps adds some entries by itself. */
    reload?: () => Promise<T[]>;
  },
): PlannedAction[] {
  const targets = new Map(o.target.map((entry) => [o.targetKey(entry), entry]));
  const actions = o.source.map((entry): PlannedAction => {
    const key = o.sourceKey(entry);
    const name = `${o.what} "${key}"`;
    const existing = targets.get(key);
    if (!existing) {
      return {
        kind: "create",
        name,
        run: async () => {
          try {
            await o.create(entry);
          } catch (error) {
            const now = (await o.reload?.().catch(() => []))?.find((candidate) => o.targetKey(candidate) === key);
            if (!now) {
              throw error;
            }
            if (o.update && differences(o.sourceFields(entry), o.targetFields(now)).length > 0) {
              await o.update(entry, now);
            }
          }
        },
      };
    }
    const different = differences(o.sourceFields(entry), o.targetFields(existing));
    if (different.length === 0) {
      return { kind: "same", name };
    }
    return o.update ? { kind: "update", name, detail: different.join(", "), run: () => o.update!(entry, existing) } : { kind: "same", name, detail: "exists and is left as it is" };
  });
  if (copy.fresh && o.remove) {
    const wanted = new Set(o.source.map(o.sourceKey));
    for (const entry of o.target.filter((candidate) => !wanted.has(o.targetKey(candidate)) && !o.keep?.(candidate))) {
      actions.push({ kind: "remove", name: `${o.what} "${o.targetKey(entry)}"`, detail: "default of a new project, not in the source", run: () => o.remove!(entry) });
    }
  }
  return actions;
}

/** Runs a job for every item, a few at a time; throws one error that says how many failed and why. */
export async function each<T>(items: T[], job: (item: T) => Promise<unknown>, what: string): Promise<void> {
  let next = 0;
  const failures: string[] = [];
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++]!;
        await job(item).catch((error: unknown) => failures.push(errorText(error)));
      }
    }),
  );
  if (failures.length > 0) {
    throw new Error(`${failures.length} of ${items.length} ${what} failed: ${failures[0]}`);
  }
}
