import { SETTINGS_SECTIONS, type SettingsProjectResult, type SettingsSectionKey, type SettingsSectionResult } from "@atm/shared";
import { errorText, type PlannedAction, type ProjectCopy, type Section } from "./plan.js";
import { SECTIONS } from "./sections.js";

export { Globals } from "./globals.js";
export { ProjectCopy } from "./plan.js";

export interface SettingsProblem {
  /** Set by hand: a warning. Failed: an error. */
  kind: "manual" | "failed";
  section: string;
  /** What is affected, e.g. `tree "Features"`. */
  item: string;
  reason: string;
}

export interface SettingsReporter {
  log(level: "info" | "warn", message: string): void;
  phase(name: string): void;
  problem(problem: SettingsProblem): void;
  /** Throws when the user cancelled the run. */
  checkCancelled(): void;
  progress(): void;
}

const DONE = { create: "created", update: "updated", remove: "removed" } as const;
const labelOf = (key: SettingsSectionKey) => SETTINGS_SECTIONS.find((section) => section.key === key)!.label;

/**
 * Copies the chosen settings of one project. `before` runs ahead of the test cases, which need the
 * fields, layers and workflows; `after` does what has to wait for them.
 */
export class SettingsCopier {
  readonly result: SettingsProjectResult;
  private readonly sections: Section[];

  constructor(
    private readonly copy: ProjectCopy,
    keys: SettingsSectionKey[],
    private readonly dryRun: boolean,
    private readonly reporter: SettingsReporter,
    names: { sourceName: string; targetName: string },
  ) {
    this.sections = SECTIONS.filter((section) => keys.includes(section.key));
    this.result = { ...names, sections: [] };
  }

  async before(): Promise<void> {
    if (this.dryRun && this.copy.targetId === null) {
      this.reporter.log("info", "A new project comes with defaults of Allure TestOps, such as trees, dashboards and custom fields. Those the source does not have are removed.");
    }
    for (const section of this.sections) {
      if (section.plan) {
        await this.section(section, (copy) => section.plan!(copy));
      }
    }
  }

  async after(): Promise<void> {
    for (const section of this.sections) {
      if (section.finish) {
        await this.section(section, (copy) => section.finish!(copy));
      }
    }
  }

  private count(key: SettingsSectionKey): SettingsSectionResult {
    let entry = this.result.sections.find((section) => section.key === key);
    if (!entry) {
      entry = { key, shared: 0, created: 0, updated: 0, removed: 0, same: 0, manual: 0, failed: 0 };
      this.result.sections.push(entry);
    }
    return entry;
  }

  private async section(section: Section, plan: (copy: ProjectCopy) => Promise<PlannedAction[]>) {
    const { reporter } = this;
    reporter.checkCancelled();
    const label = labelOf(section.key);
    reporter.phase(`${this.dryRun ? "Checking" : "Copying"} project settings: ${label}`);
    const counts = this.count(section.key);
    const workflowChanges = this.copy.workflows.changes;
    let actions: PlannedAction[];
    try {
      actions = await plan(this.copy);
    } catch (error) {
      counts.failed += 1;
      reporter.log("warn", `${label}: not copied, the settings could not be read: ${errorText(error)}`);
      reporter.problem({ kind: "failed", section: label, item: "the whole section", reason: errorText(error) });
      this.copy.globals.takePending();
      return;
    }
    counts.shared += this.copy.workflows.changes - workflowChanges;
    for (const action of this.copy.globals.takePending()) {
      await this.run(section, label, action, true);
    }
    for (const action of actions) {
      await this.run(section, label, action, false);
    }
    reporter.progress();
  }

  private async run(section: Section, label: string, action: PlannedAction, shared: boolean) {
    const { reporter } = this;
    const counts = this.count(section.key);
    const text = `${label}: ${action.name}`;
    const detail = action.detail ? ` (${action.detail})` : "";
    if (action.kind === "same") {
      counts.same += 1;
      if (action.detail) {
        reporter.log("info", `${text}: ${action.detail}.`);
      }
      return;
    }
    if (action.kind === "manual") {
      counts.manual += 1;
      reporter.log("warn", `${text}: ${action.detail}.`);
      reporter.problem({ kind: "manual", section: label, item: action.name, reason: action.detail ?? "" });
      return;
    }
    reporter.checkCancelled();
    const done = DONE[action.kind];
    const where = shared ? " for the whole target instance" : "";
    if (!this.dryRun) {
      try {
        await action.run!();
      } catch (error) {
        counts.failed += 1;
        reporter.log("warn", `${text} was not ${done}: ${errorText(error)}`);
        reporter.problem({ kind: "failed", section: label, item: action.name, reason: errorText(error) });
        return;
      }
    }
    counts[shared ? "shared" : done] += 1;
    reporter.log("info", `${text} ${this.dryRun ? "will be " : ""}${done}${where}${detail}.`);
  }
}
