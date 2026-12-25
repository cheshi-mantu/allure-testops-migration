import type { TestOpsClient, ToNamed } from "../../testops/client.js";
import type { PlannedAction } from "./plan.js";

/** Entries of the whole instance the settings of a project refer to. Statuses and workflows go through WorkflowCloner. */
const KINDS = {
  customField: { label: "custom field", path: "api/rs/cf" },
  envVar: { label: "environment variable", path: "api/rs/ev" },
  layer: { label: "test layer", path: "api/rs/testlayer" },
  role: { label: "role", path: "api/rs/role" },
  category: { label: "shared error category", path: "api/rs/category" },
  categoryMatcher: { label: "shared error rule", path: "api/rs/categorymatcher" },
  permissionSet: { label: "permission set", path: "api/rs/permissionset" },
  group: { label: "group", path: "api/rs/accessgroup" },
} as const;
export type GlobalKind = keyof typeof KINDS;

type Body = Record<string, unknown>;

/** An entry of the target, there or about to be created. */
export interface GlobalRef {
  name: string;
  /** The target has no such entry, or not yet. */
  readonly missing: boolean;
  /** Id in the target; throws while the entry is not created. */
  id(): number;
}

/**
 * Finds entries of the target by name, since ids differ between instances. A missing entry is planned:
 * `takePending` hands out the actions that create them, which run before the settings that use them.
 * One object serves all projects of a run, so an entry is created once.
 */
export class Globals {
  private readonly lists = new Map<GlobalKind, Promise<ToNamed[]>>();
  private readonly refs = new Map<string, Promise<GlobalRef>>();
  private pending: PlannedAction[] = [];

  constructor(private readonly target: TestOpsClient) {}

  need(kind: GlobalKind, name: string, body: () => Body = () => ({ name })): Promise<GlobalRef> {
    const key = `${kind}:${name}`;
    let ref = this.refs.get(key);
    if (!ref) {
      ref = this.find(kind, name).then((found) => this.reference(kind, name, found, body));
      this.refs.set(key, ref);
      ref.catch(() => this.refs.delete(key));
    }
    return ref;
  }

  /** Something else to do for the whole instance, e.g. adding values to a shared field. */
  plan(action: PlannedAction): void {
    this.pending.push(action);
  }

  takePending(): PlannedAction[] {
    const actions = this.pending;
    this.pending = [];
    return actions;
  }

  private async find(kind: GlobalKind, name: string, fresh = false): Promise<ToNamed | undefined> {
    if (kind === "customField") {
      // Test cases look fields up by the exact name too.
      return (await this.target.suggestCustomFields(name)).find((field) => field.name === name);
    }
    if (fresh || !this.lists.has(kind)) {
      const list = this.target.all<ToNamed>(KINDS[kind].path);
      this.lists.set(kind, list);
      list.catch(() => this.lists.delete(kind));
    }
    const list = await this.lists.get(kind)!;
    return list.find((entry) => entry.name === name) ?? list.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  }

  private reference(kind: GlobalKind, name: string, found: ToNamed | undefined, body: () => Body): GlobalRef {
    const { label, path } = KINDS[kind];
    let id = found?.id;
    if (!found) {
      this.pending.push({
        kind: "create",
        name: `${label} "${name}"`,
        run: async () => {
          try {
            id = (await this.target.http.json<ToNamed>("POST", path, { body: body() })).id;
          } catch (error) {
            // A failed answer does not mean nothing was created: look before giving up.
            id = (await this.find(kind, name, true).catch(() => undefined))?.id;
            if (id === undefined) {
              throw error;
            }
          }
        },
      });
    }
    return {
      name,
      get missing() {
        return id === undefined;
      },
      id: () => {
        if (id === undefined) {
          throw new Error(`The ${label} "${name}" was not created.`);
        }
        return id;
      },
    };
  }
}
