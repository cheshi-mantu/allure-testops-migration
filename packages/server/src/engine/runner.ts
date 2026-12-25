import { randomUUID } from "node:crypto";
import {
  runContext,
  QASE_RATE_LIMITS,
  testRailRequestsPerMinute,
  type LogLevel,
  type PlannedCase,
  type PlannedNote,
  type PlannedStep,
  type Profile,
  type RunLogEntry,
  type RunSummary,
  sourceFileId,
} from "@atm/shared";
import { sharedRateLimiter, type RateLimiter } from "../http/rateLimiter.js";
import { Globals, ProjectCopy, SettingsCopier, type SettingsReporter } from "../fromtestops/settings/index.js";
import { requireProjects, sourceClient } from "../fromtestops/source.js";
import { WorkflowCloner } from "../fromtestops/workflows.js";
import { QASE_WINDOW_MS, QaseClient, qaseRequestsPerWindow } from "../qase/client.js";
import { isAdmin, TestOpsClient } from "../testops/client.js";
import { discoverTestOps, requireTestOpsProject } from "../testops/discovery.js";
import type { RunStore } from "../storage/runs.js";
import { CaseSkipped } from "./errors.js";
import { explain, fieldFor, isTransient, KnownProblem, OperationFailed, ProblemCollector, serviceOf, type ProblemInput } from "./problems.js";
import type { RetryInfo } from "../http/httpClient.js";
import { TargetResolver } from "./targets.js";
import { caseLabel, prepareSource, type PreparedSource, type SourceCase, type SourceDeps } from "./sources.js";
import { TestOpsWriter } from "./writer.js";

type Listener = (event: { type: "log"; entry: RunLogEntry } | { type: "summary"; summary: RunSummary }) => void;

class CancelledError extends Error {}

/** One migration or dry run in progress. */
export class Run {
  readonly summary: RunSummary;
  private seq = 0;
  private pendingLog: RunLogEntry[] = [];
  private readonly listeners = new Set<Listener>();
  private cancelled = false;
  private flushTimer: NodeJS.Timeout | null = null;
  private rateLimit: { limiter: RateLimiter; requests: number; waitedMs: number } | null = null;
  private readonly problems = new ProblemCollector();
  /** Cases that failed on the server side and get a second attempt at the end. */
  private readonly retried = new Set<string>();

  /** Target project of the case being migrated, for links in the log when a run writes to several projects. */
  private targetProject: number | null = null;
  /** Copies of another Allure TestOps: workflows and statuses of the source, created in the target when missing. */
  private workflowCloner: WorkflowCloner | null = null;

  constructor(
    /** For a run over several projects, the profile of the project being migrated. */
    private profile: Profile,
    dryRun: boolean,
    private readonly store: RunStore,
    private readonly deps: RunDeps,
  ) {
    this.summary = {
      id: `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`,
      profileId: profile.id,
      dryRun,
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      counters: { total: 0, processed: 0, created: 0, updated: 0, failed: 0, skipped: 0 },
      phase: "Starting",
      error: null,
      context: runContext(profile, sourceLabelOf(profile)),
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  cancel() {
    this.cancelled = true;
    this.log("warn", `Cancellation requested during "${this.summary.phase}"; stopping after the current step.`);
  }

  private checkCancelled() {
    if (this.cancelled) {
      throw new CancelledError("Cancelled");
    }
  }

  log(level: LogLevel, message: string, caseId?: string, targetId?: number, problem?: string) {
    const entry: RunLogEntry = {
      seq: ++this.seq,
      time: new Date().toISOString(),
      level,
      message,
      caseId,
      targetId,
      problem,
      ...(targetId !== undefined && this.targetProject !== null ? { targetProjectId: this.targetProject } : {}),
    };
    this.pendingLog.push(entry);
    this.listeners.forEach((listener) => listener({ type: "log", entry }));
    this.flushSoon();
  }

  /**
   * Records a problem for a case. Errors are logged for every case; a warning is logged the first time
   * only, the Problems list counts the rest.
   */
  private report(level: "warn" | "error", message: string, problem: ProblemInput, testCase?: SourceCase) {
    const entry = this.problems.report({ ...problem, level: level === "error" ? "error" : problem.level }, testCase ? caseLabel(testCase) : undefined);
    if (level === "error" || entry.count === 1) {
      this.log(level, message, testCase?.key, undefined, entry.key);
    }
  }

  private noteProblem(note: PlannedNote): ProblemInput {
    return {
      key: `${note.code}:${note.fix?.field ?? ""}`,
      code: note.code,
      level: "warn",
      title: note.summary ?? note.text,
      hint: note.hint ?? "",
      fix: note.fix,
    };
  }

  private emitSummary() {
    this.summary.problems = this.problems.list();
    this.listeners.forEach((listener) => listener({ type: "summary", summary: { ...this.summary, counters: { ...this.summary.counters } } }));
    this.flushSoon();
  }

  private flushSoon() {
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => void this.flush(), 500);
    }
  }

  async flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const entries = this.pendingLog;
    this.pendingLog = [];
    await this.store.appendLog(this.profile.id, this.summary.id, entries);
    await this.store.save(this.summary);
  }

  private phase(name: string) {
    this.summary.phase = name;
    this.log("info", name);
    this.emitSummary();
  }

  async execute(): Promise<void> {
    let stoppedIn = "";
    try {
      await this.work();
      stoppedIn = this.summary.phase;
      this.summary.status = this.cancelled ? "cancelled" : "finished";
      this.summary.phase = this.cancelled ? "Cancelled" : "Done";
    } catch (error) {
      stoppedIn = this.summary.phase;
      if (error instanceof CancelledError) {
        this.summary.status = "cancelled";
        this.summary.phase = "Cancelled";
      } else {
        this.summary.status = "failed";
        const explanation =
          error instanceof KnownProblem
            ? error.explanation
            : explain(error, error instanceof OperationFailed ? error.operation : "read the project", {
                profile: this.profile,
                service: serviceOf(error, this.profile),
              });
        this.summary.error =
          explanation.detail && explanation.detail !== explanation.title
            ? `${explanation.title} Server message: "${explanation.detail}".`
            : explanation.title;
        this.summary.errorHint = explanation.hint;
        this.summary.errorFix = explanation.fix;
        this.summary.phase = "Failed";
        this.log("error", `Stopped during "${stoppedIn}": ${this.summary.error} ${explanation.hint}`);
      }
    } finally {
      this.summary.finishedAt = new Date().toISOString();
      this.log(this.summary.status === "finished" ? "info" : "warn", this.closingMessage(stoppedIn));
      if (this.rateLimit) {
        const { limiter, requests, waitedMs } = this.rateLimit;
        const waited = Math.round((limiter.waitedMs - waitedMs) / 1000);
        this.log("info", `${this.profile.source === "qase" ? "Qase" : "TestRail"} API: ${limiter.requests - requests} request(s)${waited > 0 ? `, ${waited}s spent waiting for the rate limit` : ""}.`);
      }
      this.emitSummary();
      await this.flush();
    }
  }

  /** The last line of the log: what was done, and for a stopped run, where it stopped. */
  private closingMessage(stoppedIn: string): string {
    const { total, processed, created, updated, failed, skipped } = this.summary.counters;
    if (this.settingsOnly()) {
      const what = this.summary.dryRun ? "Dry run" : "Copy of project settings";
      const count = (key: "manual" | "failed") => (this.summary.settings ?? []).flatMap((project) => project.sections).reduce((sum, section) => sum + section[key], 0);
      const result = `${count("failed")} failed, ${count("manual")} left to set by hand`;
      return this.summary.status === "finished" ? `${what} finished: ${result}.` : `${what} ${this.summary.status} during "${stoppedIn}": ${result}. Run it again to continue; what is already the same is left as it is.`;
    }
    const notStarted = Math.max(0, total - processed);
    const rest = notStarted > 0 ? `, ${notStarted} not processed` : "";
    if (this.summary.dryRun) {
      const result = `${processed} of ${total} case(s) converted, ${failed} with errors, ${skipped} cannot be imported${rest}`;
      switch (this.summary.status) {
        case "cancelled":
          return `Dry run cancelled during "${stoppedIn}": ${result}. The check is incomplete.`;
        case "failed":
          return `Dry run failed during "${stoppedIn}": ${result}.`;
        default:
          return `Dry run finished: ${result}.`;
      }
    }
    const result = `${created} created, ${updated} updated, ${failed} failed, ${skipped} skipped of ${total}${rest}`;
    switch (this.summary.status) {
      case "cancelled":
        return `Migration cancelled during "${stoppedIn}": ${result}. Run it again to continue; migrated cases are updated, not duplicated.`;
      case "failed":
        return `Migration failed during "${stoppedIn}": ${result}.`;
      default:
        return `Finished: ${result}.`;
    }
  }

  /** A copy of another Allure TestOps without its test cases. */
  private settingsOnly(): boolean {
    return this.profile.source === "testops" && !this.profile.testopsSource.copyCases;
  }

  private async work() {
    const profile = this.profile;
    const fileId = sourceFileId(profile);
    if (fileId) {
      const file = (await this.deps.files.list().catch(() => [])).find((f) => f.id === fileId);
      if (file) {
        this.summary.context!.sourceLabel = file.name;
      }
    }
    this.phase(
      profile.source === "csv"
        ? "Reading the CSV file"
        : profile.source === "xml"
          ? "Reading the XML file"
          : profile.source === "gherkin"
            ? "Reading the feature files"
          : profile.source === "xray"
            ? "Connecting to Jira and Xray"
            : profile.source === "zephyr"
              ? "Connecting to Jira and Zephyr"
            : profile.source === "squad"
              ? "Connecting to Jira and Zephyr Squad"
            : profile.source === "qase"
              ? "Connecting to Qase"
              : profile.source === "alm"
                ? "Connecting to ALM"
              : profile.source === "testops"
                ? "Connecting to both Allure TestOps instances"
                : "Connecting to TestRail",
    );
    if (profile.source === "testrail") {
      const perMinute = testRailRequestsPerMinute(profile.testrail.connection);
      if (perMinute === null) {
        this.log("info", "TestRail rate limit: off.");
      } else {
        const limiter = sharedRateLimiter(profile.testrail.connection.endpoint, perMinute);
        this.rateLimit = { limiter, requests: limiter.requests, waitedMs: limiter.waitedMs };
        this.log("info", `TestRail rate limit: ${perMinute} requests per minute, shared by everything this tool sends to that TestRail instance.`);
      }
    }
    if (profile.source === "qase") {
      const limiter = new QaseClient(profile.qase.connection).rateLimiter;
      this.rateLimit = { limiter, requests: limiter.requests, waitedMs: limiter.waitedMs };
      this.log(
        "info",
        `Qase rate limit: ${QASE_RATE_LIMITS[profile.qase.connection.rateLimit]} requests per minute for the whole workspace on this plan. The tool sends at most ${qaseRequestsPerWindow(profile.qase.connection)} every ${QASE_WINDOW_MS / 1000} seconds, and waits as long as Qase asks when it still answers "too many requests".`,
      );
    }
    const retryLog = (service: string) => this.retryLog(service);
    if (profile.source === "testops") {
      await this.workTestOps(retryLog);
      return;
    }
    await this.runProject(retryLog);
  }

  /**
   * Another Allure TestOps as the source: its chosen projects one after another, each into a
   * project of the target with the same name, found or created.
   */
  private async workTestOps(retryLog: (service: string) => (info: RetryInfo) => void) {
    const original = this.profile;
    requireProjects(original);
    const sourceTestOps = sourceClient(original, retryLog("Source Allure TestOps"));
    const testops = new TestOpsClient(original.testops.connection, undefined, retryLog("Allure TestOps"));
    const targetProjects = await testops.projects();
    const targetIntegrations = await testops.instanceIntegrations().catch(() => []);
    const { copyCases, settings } = original.testopsSource;
    const me = settings.enabled ? await this.requireAdmin(testops) : "";
    const globals = new Globals(testops);
    if (settings.enabled) {
      this.summary.settings = [];
    }
    this.workflowCloner = new WorkflowCloner(sourceTestOps, testops, this.summary.dryRun, (level, message) => this.log(level, message));
    const pairs = original.testopsSource.projects;
    for (const [index, pair] of pairs.entries()) {
      this.checkCancelled();
      this.phase(`Project ${index + 1} of ${pairs.length}: ${pair.sourceName} → ${pair.targetName}`);
      let project = targetProjects.find((p) => p.name === pair.targetName) ?? null;
      const found = project !== null;
      if (project) {
        this.log("info", `Target project "${project.name}" (#${project.id}) exists${copyCases ? ": its cases are found by their migration tag and updated" : ""}.`);
      } else if (this.summary.dryRun) {
        this.log("info", `Target project "${pair.targetName}" will be created.`);
      } else {
        try {
          project = await testops.createProject(pair.targetName);
        } catch (error) {
          throw new OperationFailed("create the project", error);
        }
        targetProjects.push(project);
        this.log("info", `Created target project "${project.name}" (#${project.id}).`);
      }

      let copier: SettingsCopier | null = null;
      if (settings.enabled) {
        const chosen = Object.entries(original.testopsSource.integrations).filter((entry): entry is [string, number] => entry[1] !== null);
        const copy = new ProjectCopy(
          sourceTestOps,
          testops,
          pair.sourceId,
          project?.id ?? null,
          !found,
          globals,
          this.workflowCloner,
          new Map(chosen.map(([source, target]) => [Number(source), target])),
          me,
        );
        copier = new SettingsCopier(copy, settings.sections, this.summary.dryRun, this.settingsReporter(), { sourceName: pair.sourceName, targetName: pair.targetName });
        this.summary.settings!.push(copier.result);
        await copier.before();
      }
      if (!copyCases) {
        await copier?.after();
        continue;
      }

      // Integrations the source project uses, through the integrations chosen for them in the target.
      const used = await sourceTestOps.projectIntegrations(pair.sourceId).catch(() => []);
      const wanted = [...new Set(used.map((i) => original.testopsSource.integrations[String(i.id)]).filter((id): id is number => typeof id === "number"))];
      const enabled = new Set(project ? (await testops.projectIntegrations(project.id).catch(() => [])).map((i) => i.id) : []);
      for (const id of wanted.filter((id) => !enabled.has(id))) {
        const name = targetIntegrations.find((i) => i.id === id)?.name ?? `#${id}`;
        if (!project || this.summary.dryRun) {
          this.log("info", `Integration "${name}" will be added to project "${pair.targetName}".`);
          continue;
        }
        try {
          await testops.addIntegrationToProject(project.id, id);
          this.log("info", `Added integration "${name}" to project "${project.name}".`);
        } catch (error) {
          const explanation = explain(error, "add the integration", { profile: original, service: "Allure TestOps" });
          this.report("warn", `Integration "${name}" was not added to project "${project.name}": ${explanation.title}`, {
            ...explanation,
            key: `integration-not-added:${id}`,
            code: "integration-not-added",
            level: "warn",
            title: `Integration "${name}" could not be added to the target project "${project.name}".`,
            hint: `${explanation.hint} Add it in the settings of the project (Integrations) and run again: issues and test keys of that integration are set on the rerun.`,
          });
        }
      }

      // Trees of the source project, built from custom fields with the same names.
      // With the settings, the user chooses there whether trees and workflows of the project are copied.
      const trees = copier ? [] : await sourceTestOps.trees(pair.sourceId).catch(() => []);
      if (trees.length > 0) {
        const existing = project ? new Set((await testops.trees(project.id).catch(() => [])).map((tree) => tree.name)) : new Set<string>();
        const resolver = project ? new TargetResolver(testops, project.id, (level, message) => this.log(level, message)) : null;
        // A tree may list its fields by id only: their names come from the fields of the project.
        const fieldNames = new Map((await sourceTestOps.projectCustomFields(pair.sourceId).catch(() => [])).map((field) => [field.id, field.name]));
        for (const tree of trees.filter((tree) => !existing.has(tree.name))) {
          const fields = (tree.fields ?? []).map((field) => field.name ?? fieldNames.get(field.id)).filter((name): name is string => Boolean(name));
          if (fields.length < (tree.fields ?? []).length) {
            this.log("warn", `Tree "${tree.name}" is not copied: some of its custom fields are not in the source project.`);
            continue;
          }
          if (!resolver || this.summary.dryRun) {
            this.log("info", `Tree "${tree.name}" (${fields.join(" → ")}) will be created.`);
            continue;
          }
          try {
            const ids = [];
            for (const field of fields) {
              ids.push((await resolver.customField(field)).id);
            }
            await testops.createTree(project!.id, tree.name, ids);
            this.log("info", `Created tree "${tree.name}": ${fields.join(" → ")}.`);
          } catch (error) {
            const explanation = explain(error, "create the tree", { profile: original, service: "Allure TestOps" });
            this.report("warn", `Tree "${tree.name}" was not created: ${explanation.title}`, { ...explanation, key: `tree:${tree.name}`, code: "tree-not-created", level: "warn" });
          }
        }
      }

      // Which workflow manual and automated cases follow: the same as in the source.
      for (const schema of copier ? [] : await sourceTestOps.workflowSchemas(pair.sourceId).catch(() => [])) {
        const workflow = await this.workflowCloner.ensure(schema.workflow.name);
        if (!workflow) {
          continue;
        }
        if (!project || this.summary.dryRun) {
          this.log("info", `${schema.type} test cases of project "${pair.targetName}" will follow workflow "${workflow.name}".`);
          continue;
        }
        try {
          const existing = (await testops.workflowSchemas(project.id)).find((s) => s.type.toLowerCase() === schema.type.toLowerCase());
          if (existing?.workflow.id === workflow.id) {
            continue;
          }
          if (existing) {
            await testops.setWorkflowSchema(existing.id, workflow.id);
          } else {
            await testops.createWorkflowSchema(project.id, workflow.id, schema.type);
          }
          this.log("info", `${schema.type} test cases of project "${project.name}" follow workflow "${workflow.name}".`);
        } catch (error) {
          const explanation = explain(error, "set the workflow", { profile: original, service: "Allure TestOps" });
          this.report("warn", `The workflow of ${schema.type} test cases of project "${project.name}" was not set: ${explanation.title}`, {
            ...explanation,
            key: `workflow-schema:${schema.type}`,
            code: "workflow-schema-not-set",
            level: "warn",
            hint: `${explanation.hint} Choose the workflow in the settings of the project (Workflows) if needed.`,
          });
        }
      }

      this.profile = {
        ...original,
        testops: { ...original.testops, scope: { projectId: project?.id ?? null } },
        testopsSource: { ...original.testopsSource, projects: [pair] },
      };
      this.targetProject = project?.id ?? null;
      try {
        await this.runProject(retryLog, project === null);
      } finally {
        this.profile = original;
        this.targetProject = null;
      }
      this.checkCancelled();
      await copier?.after();
    }
  }

  /** Settings create entries of the whole instance, which only an administrator may do. Returns the user name. */
  private async requireAdmin(testops: TestOpsClient): Promise<string> {
    const me = await testops.me();
    if (!isAdmin(me)) {
      throw new KnownProblem({
        key: "settings-need-admin",
        title: `Project settings cannot be copied: the API token of the target Allure TestOps belongs to "${me.username}", who is not an administrator.`,
        hint: "Copying settings creates custom fields, roles, permission sets and other entries of the whole instance, which needs the role ROLE_ADMIN. Enter an API token of an administrator of the target on the Connections step, or turn off copying of project settings on the Options step.",
        fix: { step: "connections" },
      });
    }
    this.log("info", `The API token of the target belongs to the administrator "${me.username}".`);
    return me.username;
  }

  private settingsReporter(): SettingsReporter {
    return {
      log: (level, message) => this.log(level, message),
      phase: (name) => this.phase(name),
      progress: () => this.emitSummary(),
      checkCancelled: () => this.checkCancelled(),
      problem: ({ kind, section, item, reason }) => {
        const failed = kind === "failed";
        this.problems.report(
          {
            key: failed ? `settings-failed:${section}` : `settings-manual:${section}:${reason}`,
            code: failed ? "settings-failed" : "settings-manual",
            level: failed ? "error" : "warn",
            title: failed ? `Project settings, ${section}: some entries were not copied.` : `Project settings, ${section}: ${reason}.`,
            hint: failed
              ? "Run again: what is already the same is left as it is, and the rest is tried again. If it fails again, set these entries by hand in the target. The log has the reason for each of them."
              : "The tool cannot do this for you. The entries it concerns are listed here.",
            ...(failed ? { detail: reason } : {}),
          },
          item,
        );
      },
    };
  }

  private retryLog(service: string): (info: RetryInfo) => void {
    return (info) => this.log("warn", `${service}: ${info.url} failed (${info.reason}); retry ${info.attempt} of ${info.of} in ${Math.max(1, Math.round(info.delayMs / 1000))}s.`);
  }

  /** Reads the cases of the source and migrates them into one target project, or checks them on a dry run. */
  private async runProject(retryLog: (service: string) => (info: RetryInfo) => void, targetMissing = false) {
    const profile = this.profile;
    const log = (level: "debug" | "info" | "warn", message: string, caseId?: string) => this.log(level, message, caseId);
    const source = await prepareSource(
      profile,
      this.deps,
      log,
      retryLog(profile.source === "xray" ? "Jira or Xray" : profile.source === "zephyr" ? "Jira or Zephyr" : profile.source === "squad" ? "Jira or Zephyr Squad" : profile.source === "qase" ? "Qase" : profile.source === "alm" ? "ALM" : profile.source === "testops" ? "Source Allure TestOps" : "TestRail"),
    );
    try {
      await this.runSource(source, targetMissing);
    } finally {
      await source.close?.();
    }
  }

  private async runSource(source: PreparedSource, targetMissing: boolean) {
    const profile = this.profile;
    const log = (level: "debug" | "info" | "warn", message: string, caseId?: string) => this.log(level, message, caseId);
    if (targetMissing) {
      // A dry run for a project that is created on the migration: the cases are converted, the target is not checked.
      this.phase(`Reading test cases from ${source.name}`);
      const cases = await source.readCases(log, () => this.cancelled);
      this.summary.counters.total += cases.length;
      this.emitSummary();
      await this.dryRun(cases, source, null);
      return;
    }

    this.phase("Connecting to Allure TestOps");
    const projectId = requireTestOpsProject(profile);
    const testops = new TestOpsClient(profile.testops.connection, undefined, this.retryLog("Allure TestOps"));
    const project = await testops.project(projectId);
    this.log("info", `Target project: ${project.name} (#${project.id}).`);
    const targets = new TargetResolver(testops, projectId, (level, message) => this.log(level, message), this.workflowCloner ?? undefined);

    this.checkCancelled();
    this.phase(`Reading test cases from ${source.name}`);
    const cases = await source.readCases(log, () => this.cancelled);
    this.summary.counters.total += cases.length;
    this.log("info", `${cases.length} test case(s) to migrate.`);
    this.emitSummary();

    if (this.summary.dryRun) {
      await this.dryRun(cases, source, testops);
      return;
    }

    this.checkCancelled();
    this.phase("Preparing custom fields and tree");
    await this.prepareStructure(testops, targets, projectId, source);

    this.checkCancelled();
    this.phase("Migrating test cases");
    const writer = new TestOpsWriter(profile, testops, source.assets, targets, projectId);
    const casesByKey = new Map(cases.map((c) => [c.key, c]));
    const migratedKeys = new Set<string>();
    const relink = new Set<string>();
    const retry: SourceCase[] = [];

    await pool(cases, profile.options.concurrency, async (testCase) => {
      if (this.cancelled) {
        return;
      }
      const ok = await this.migrateOne(testCase, source, writer, retry);
      migratedKeys.add(testCase.key);
      if (ok && ok.linkedCaseIds.some((id) => casesByKey.has(id) && !migratedKeys.has(id))) {
        relink.add(testCase.key);
      }
    });
    this.checkCancelled();

    if (retry.length > 0) {
      // Server side failures often pass: try once more, one case at a time, after a pause.
      this.phase(`Trying ${retry.length} case(s) again that failed because of server errors`);
      await new Promise((resolve) => setTimeout(resolve, this.deps.retryPauseMs ?? RETRY_PAUSE_MS));
      for (const testCase of retry) {
        this.checkCancelled();
        const ok = await this.migrateOne(testCase, source, writer, null);
        if (ok && ok.linkedCaseIds.some((id) => casesByKey.has(id))) {
          relink.add(testCase.key);
        }
      }
    }

    if (relink.size > 0) {
      this.phase(`Updating links in ${relink.size} case(s) that point to cases migrated later`);
      await pool([...relink], profile.options.concurrency, async (key) => {
        const { planned, linkedCaseIds } = source.transform(casesByKey.get(key)!);
        try {
          await writer.writeCase(planned, linkedCaseIds, (level, message) => this.log(level, message, key));
        } catch (error) {
          this.log("warn", `Links were not updated: ${errorMessage(error)}`, key);
        }
      });
    }
  }

  /**
   * `retryLater`: collects cases that failed on the server side instead of reporting them; null on the last attempt.
   * A case counts as processed once, on its first attempt.
   */
  private async migrateOne(testCase: SourceCase, source: PreparedSource, writer: TestOpsWriter, retryLater: SourceCase[] | null) {
    const firstAttempt = retryLater !== null || !this.retried.has(testCase.key);
    try {
      const where = caseLabel(testCase);
      const result = source.transform(testCase);
      result.planned.notes.forEach((note) => this.report("warn", `${where}: ${note.text}`, this.noteProblem(note), testCase));
      const written = await writer.writeCase(result.planned, result.linkedCaseIds, (level, message, problem) =>
        problem ? this.report(level === "error" ? "error" : "warn", `${where}: ${message}`, problem, testCase) : this.log(level, `${where}: ${message}`, testCase.key),
      );
      this.summary.counters[written.created ? "created" : "updated"] += 1;
      const again = this.retried.has(testCase.key) ? " on the second attempt" : "";
      this.log("info", `${where}: ${written.created ? "created" : "updated"} "${result.planned.name}"${again}`, testCase.key, written.testCaseId);
      return result;
    } catch (error) {
      if (error instanceof CaseSkipped) {
        this.summary.counters.skipped += 1;
        this.report("warn", error.message, this.noteProblem(error.note), testCase);
        return null;
      }
      if (retryLater && isTransient(error)) {
        retryLater.push(testCase);
        this.retried.add(testCase.key);
        this.log("warn", `${caseLabel(testCase)}: "${testCase.title}" failed because of a server error (${errorMessage(error)}); it is tried again at the end of the run.`, testCase.key);
        return null;
      }
      this.summary.counters.failed += 1;
      const explanation =
        error instanceof KnownProblem
          ? error.explanation
          : explain(error, error instanceof OperationFailed ? error.operation : "update the test case", {
              profile: this.profile,
              service: serviceOf(error, this.profile),
            });
      this.report(
        "error",
        `${caseLabel(testCase)}: failed "${testCase.title}": ${explanation.title}${explanation.detail ? ` ${explanation.detail}` : ""}`,
        { ...explanation, code: "failed", level: "error" },
        testCase,
      );
      return null;
    } finally {
      if (firstAttempt) {
        this.summary.counters.processed += 1;
      }
      this.emitSummary();
    }
  }

  private async dryRun(cases: SourceCase[], source: PreparedSource, testops: TestOpsClient | null) {
    this.phase("Checking conversion");
    const fieldValues = new Map<string, Set<string>>();
    // Value -> cases using it, so missing objects in Allure TestOps can be reported per case.
    const layers = new Map<string, SourceCase[]>();
    const statuses = new Map<string, SourceCase[]>();
    const owners = new Map<string, SourceCase[]>();
    const members = new Map<string, SourceCase[]>();
    const roles = new Map<string, SourceCase[]>();
    const sharedSteps = new Set<number>();
    const workflows = new Set<string>();
    let attachments = 0;
    const count = (map: Map<string, SourceCase[]>, key: string | null, testCase: SourceCase) => {
      if (key) {
        map.set(key, [...(map.get(key) ?? []), testCase]);
      }
    };

    for (const testCase of cases) {
      this.checkCancelled();
      try {
        const where = caseLabel(testCase);
        const { planned } = source.transform(testCase);
        planned.notes.forEach((note) => this.report("warn", `${where}: ${note.text}`, this.noteProblem(note), testCase));
        this.log("info", `${where}: "${planned.name}" ${describePlan(planned)}`, testCase.key);
        for (const [name, values] of Object.entries(planned.customFields)) {
          const set = fieldValues.get(name) ?? new Set<string>();
          values.forEach((value) => set.add(value));
          fieldValues.set(name, set);
        }
        count(layers, planned.layer, testCase);
        count(statuses, planned.status, testCase);
        count(owners, planned.owner, testCase);
        planned.members.forEach((member) => {
          count(members, member.name, testCase);
          count(roles, member.role, testCase);
        });
        planned.scenario.forEach((step) => step.type === "shared" && sharedSteps.add(step.sourceId));
        if (planned.workflow) {
          workflows.add(planned.workflow);
        }
        attachments += planned.attachments.length;
      } catch (error) {
        if (error instanceof CaseSkipped) {
          this.summary.counters.skipped += 1;
          this.report("warn", error.message, this.noteProblem(error.note), testCase);
          this.summary.counters.processed += 1;
          continue;
        }
        this.summary.counters.failed += 1;
        this.report(
          "error",
          `${caseLabel(testCase)}: cannot convert "${testCase.title}": ${errorMessage(error)}`,
          {
            key: "convert-failed",
            code: "convert-failed",
            level: "error",
            title: "Some cases could not be converted.",
            hint: "Open an affected case on the Preview step to see what it contains. If the reason is unclear, download the log and send it to support.",
            detail: errorMessage(error),
          },
          testCase,
        );
      }
      this.summary.counters.processed += 1;
      if (this.summary.counters.processed % 50 === 0) {
        this.emitSummary();
      }
    }

    // Workflows of the cases that the target lacks, or whose statuses it lacks: logged as created.
    for (const name of workflows) {
      await this.workflowCloner?.ensure(name);
    }
    if (!testops) {
      this.log("info", "The target project does not exist yet, so custom fields, layers, statuses and users are checked when it is migrated.");
      return;
    }
    this.phase("Checking the Allure TestOps project");
    const target = await discoverTestOps(this.profile, testops);
    target.warnings.forEach((warning) => this.log("warn", warning));
    const testKeyIntegration = this.profile.options.testKeyIntegrationId;
    if (testKeyIntegration) {
      const integration = target.integrations.find((i) => i.id === testKeyIntegration);
      if (integration) {
        this.log("info", `Test keys are written through the integration "${integration.name}".`);
      } else {
        this.report("warn", `Integration #${testKeyIntegration} for test keys is not enabled in the project; test keys would not be set.`, {
          key: "test-key-integration-missing",
          code: "test-key-integration-missing",
          level: "warn",
          title: "The integration chosen for test keys is not enabled in the Allure TestOps project.",
          hint: "Choose an enabled integration for test keys on the Options step, or turn test keys off.",
          fix: { step: "options" },
        });
      }
    }
    for (const [name, values] of fieldValues) {
      this.checkCancelled();
      const field = target.customFields.find((f) => f.name === name);
      if (!field) {
        this.log("info", `Custom field "${name}" will be created with ${values.size} value(s).`);
        continue;
      }
      if (!field.inProject) {
        this.log("info", `Custom field "${name}" exists and will be added to the project.`);
      }
      // Look the values up one by one: global fields can hold many thousands of values.
      const checked = [...values].slice(0, VALUE_CHECK_LIMIT);
      this.log("info", `Custom field "${name}": checking ${checked.length} of ${values.size} value(s) from the source...`);
      const existing = await testops.existingCustomFieldValues(field.id, checked).catch((error) => {
        const explanation = explain(error, "read the project", { profile: this.profile, service: "Allure TestOps" });
        this.report("warn", `Custom field "${name}": values could not be checked: ${explanation.title}`, {
          ...explanation,
          key: `cf-check:${name}`,
          code: "cf-check-failed",
          level: "warn",
          title: `Values of custom field "${name}" could not be checked in Allure TestOps.`,
        });
        return null;
      });
      if (existing) {
        const added = checked.filter((value) => !existing.has(value));
        this.log(
          "info",
          added.length > 0
            ? `Custom field "${name}": ${added.length} new value(s), e.g. ${added.slice(0, 5).map((v) => `"${v}"`).join(", ")}.`
            : `Custom field "${name}": all checked values exist.`,
        );
      }
    }
    for (const [name, affected] of layers) {
      if (!target.layers.some((layer) => layer.name.toLowerCase() === name.toLowerCase())) {
        this.log("info", `Test layer "${name}" will be created (${affected.length} case(s)).`);
      }
    }
    const fieldOf = (kind: string) => fieldFor(this.profile, (t) => t.kind === kind);
    for (const [name, affected] of statuses) {
      // A copy of another Allure TestOps creates missing statuses with their workflows.
      if (this.workflowCloner === null && !target.statuses.some((status) => status.name.toLowerCase() === name.toLowerCase())) {
        for (const testCase of affected) {
          this.report("warn", `Status "${name}" does not exist in Allure TestOps; ${affected.length} case(s) would keep the default status.`, {
            key: `status:${name}`,
            code: "status-missing",
            level: "warn",
            title: `Status "${name}" does not exist in Allure TestOps; these cases would keep the default status.`,
            hint: "Statuses belong to the project's workflow and are not created by the migration. Map this value to an existing status in the value mapping of the status field, or add the status to the workflow in Allure TestOps.",
            fix: { step: "fields", field: fieldOf("status") },
          }, testCase);
        }
      }
    }
    if (target.users) {
      // Same lookup as the migration: by user name, or by email.
      const known = new Set(target.users.flatMap((user) => [user.username, ...(user.email ? [user.email.toLowerCase()] : [])]));
      for (const [map, isOwner] of [[owners, true], [members, false]] as const) {
        for (const [name, affected] of map) {
          if (known.has(name) || known.has(name.toLowerCase())) {
            continue;
          }
          for (const testCase of affected) {
            this.report("warn", `"${name}" is not an Allure TestOps user; ${affected.length} case(s) would miss this ${isOwner ? "owner" : "member"}.`, {
              key: `user:${name}`,
              code: "user-missing",
              level: "warn",
              title: `"${name}" is not an Allure TestOps user, so it would not be set as ${isOwner ? "owner" : "member"}.`,
              hint: "Map the source user to an existing Allure TestOps user name in the value mapping of the field, or create the user in Allure TestOps first.",
              fix: { step: "fields", field: fieldOf(isOwner ? "owner" : "role") },
            }, testCase);
          }
        }
      }
    } else if (owners.size + members.size > 0) {
      this.log("info", "The token cannot list users, so owners and members are not checked in advance.");
    }
    for (const [name, affected] of roles) {
      if (!target.roles.some((role) => role.name.toLowerCase() === name.toLowerCase())) {
        for (const testCase of affected) {
          this.report("warn", `Role "${name}" does not exist in Allure TestOps; ${affected.length} case(s) would miss these members.`, {
            key: `role:${name}`,
            code: "role-missing",
            level: "warn",
            title: `Role "${name}" does not exist in Allure TestOps, so members with it would not be set.`,
            hint: "Choose an existing role for the column, or create the role in Allure TestOps (Administration, Roles) first.",
            fix: { step: "fields", field: fieldFor(this.profile, (t) => t.kind === "role" && t.role === name) },
          }, testCase);
        }
      }
    }
    if (this.profile.structure.createTree && this.structureFieldNames(source).length > 0) {
      const exists = target.trees.some((tree) => tree.name === this.profile.structure.treeName);
      this.log("info", exists ? `Tree "${this.profile.structure.treeName}" already exists and is kept.` : `Tree "${this.profile.structure.treeName}" will be created.`);
    }
    if (this.profile.source === "xray") {
      this.log(
        "info",
        `${sharedSteps.size} called test(s) ${this.profile.options.migrateSharedSteps ? "become shared steps" : "are copied into the tests that call them"}; ${attachments} image(s) in Jira text; files of steps and issues are migrated too.`,
      );
    }
    if (source.testrail) {
      this.log("info", `${sharedSteps.size} shared step(s) and ${attachments} inline attachment(s) are referenced; attachments of cases are migrated too.`);
      // One attachment listing per case, one download per attachment, one read per shared step.
      const requests = cases.length + attachments + sharedSteps.size;
      const perMinute = testRailRequestsPerMinute(this.profile.testrail.connection);
      this.log(
        "info",
        perMinute === null
          ? `The migration needs at least ${requests} more TestRail request(s).`
          : `The migration needs at least ${requests} more TestRail request(s): about ${Math.max(1, Math.ceil(requests / perMinute))} minute(s) or more at ${perMinute} requests per minute.`,
      );
    }
    this.emitSummary();
  }

  /** Custom fields of the suite and section levels; none for a CSV file without a section path column. */
  private structureFieldNames(source: PreparedSource): string[] {
    if (source.structureFields) {
      return source.structureFields;
    }
    const structure = this.profile.structure;
    if (this.profile.source === "csv" && !this.profile.csv.pathColumn) {
      return [];
    }
    return [...new Set([structure.suiteField, ...structure.levels].filter((name): name is string => Boolean(name)))];
  }

  /** Creates the structure custom fields up front and the tree built from them. */
  private async prepareStructure(testops: TestOpsClient, targets: TargetResolver, projectId: number, source: PreparedSource) {
    const structure = this.profile.structure;
    const unique = this.structureFieldNames(source);
    const fields = [];
    for (const name of unique) {
      fields.push(await targets.customField(name));
    }
    if (!structure.createTree || fields.length === 0) {
      return;
    }
    try {
      const trees = await testops.trees(projectId);
      const existing = trees.find((tree) => tree.name === structure.treeName);
      if (existing) {
        this.log("info", `Tree "${structure.treeName}" already exists; it is left as is.`);
        return;
      }
      await testops.createTree(projectId, structure.treeName, fields.map((field) => field.id));
      this.log("info", `Created tree "${structure.treeName}": ${fields.map((field) => field.name).join(" → ")}.`);
    } catch (error) {
      const explanation = explain(error, "create the tree", { profile: this.profile, service: "Allure TestOps" });
      this.report("warn", `The tree "${structure.treeName}" was not created: ${explanation.title}`, {
        ...explanation,
        key: "tree-not-created",
        code: "tree-not-created",
        level: "warn",
        title: `The tree "${structure.treeName}" was not created: ${explanation.title}`,
        hint: `${explanation.hint} The cases are migrated anyway; you can create the tree in the project settings of Allure TestOps (Trees) from the fields ${fields.map((field) => `"${field.name}"`).join(", ")}, or turn tree creation off on the ${this.profile.source === "csv" || this.profile.source === "xml" ? "Sections" : this.profile.source === "xray" || this.profile.source === "gherkin" ? "Folders" : "Suites & sections"} step.`,
        fix: { step: "structure" },
      });
    }
  }
}

/** Values per custom field the dry run looks up in Allure TestOps. */
const VALUE_CHECK_LIMIT = 200;

/** The source of a run for people, until the run knows better (e.g. the file name). */
function sourceLabelOf(profile: Profile): string {
  switch (profile.source) {
    case "csv":
      return "CSV file";
    case "xml":
      return "XML file";
    case "gherkin":
      return "Feature files";
    case "qase":
      return `Qase project ${profile.qase.scope.projectCode || "?"}`;
    case "alm":
      return `ALM project ${profile.alm.scope.domain || "?"} / ${profile.alm.scope.project || "?"}`;
    case "zephyr":
      return `Zephyr project ${profile.zephyr.scope.projectKey || "?"}`;
    case "squad": {
      const jql = profile.squad.scope.jql.trim();
      return `Zephyr Squad project ${profile.squad.scope.projectKey || "?"}${jql ? ` (${jql})` : ""}`;
    }
    case "testops":
      return `Allure TestOps ${profile.testopsSource.connection.endpoint.replace(/^https?:\/\//, "").replace(/\/+$/, "") || "?"}: ${profile.testopsSource.projects.map((p) => p.sourceName).join(", ") || "no projects"}`;
    case "xray": {
      const jql = profile.xray.scope.jql.trim();
      return `Xray project ${profile.xray.scope.projectKey || "?"}${jql ? ` (${jql})` : ""}`;
    }
    default:
      return `TestRail project #${profile.testrail.scope.projectId ?? "?"}`;
  }
}
/** Pause before the second attempt, so an overloaded server can recover. */
const RETRY_PAUSE_MS = 5_000;

/** Short summary of a planned case for the dry run log. */
function describePlan(planned: PlannedCase): string {
  const count = (steps: PlannedStep[]): number => steps.reduce((sum, s) => sum + 1 + (s.type === "step" ? count(s.steps ?? []) : 0), 0);
  const parts = [`${count(planned.scenario)} step(s)`];
  const fieldValues = Object.values(planned.customFields).reduce((sum, v) => sum + v.length, 0);
  if (fieldValues) parts.push(`${fieldValues} custom field value(s)`);
  if (planned.tags.length > 1) parts.push(`${planned.tags.length - 1} tag(s)`);
  if (planned.issues.length) parts.push(`${planned.issues.length} issue(s)`);
  if (planned.examples?.length) parts.push(`${planned.examples.length} example(s)`);
  if (planned.testKeys?.length) parts.push(`test key ${planned.testKeys.map((k) => k.key).join(", ")}`);
  if (planned.links.length) parts.push(`${planned.links.length} link(s)`);
  if (planned.owner) parts.push(`owner ${planned.owner}`);
  if (planned.members.length) parts.push(`${planned.members.length} member(s)`);
  if (planned.attachments.length) parts.push(`${planned.attachments.length} inline attachment(s)`);
  return parts.join(", ") + ".";
}

async function pool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(lanes);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Keeps track of runs; at most one active run per profile. */
export interface RunDeps extends SourceDeps {
  /** Pause before the second attempt of cases that failed on the server side; tests shorten it. */
  retryPauseMs?: number;
}

export class RunManager {
  private readonly active = new Map<string, Run>();

  constructor(
    private readonly store: RunStore,
    private readonly deps: RunDeps,
  ) {}

  start(profile: Profile, dryRun: boolean): RunSummary {
    if (this.active.has(profile.id)) {
      throw new Error("A migration for this profile is already running.");
    }
    if (!profile.options.migrationTagPrefix.trim()) {
      throw new Error("Enter the migration tag prefix on the Options step: reruns find migrated cases by it.");
    }
    const run = new Run(profile, dryRun, this.store, this.deps);
    this.active.set(profile.id, run);
    void run.execute().finally(() => {
      if (this.active.get(profile.id) === run) {
        this.active.delete(profile.id);
      }
    });
    return run.summary;
  }

  activeRun(profileId: string): Run | undefined {
    return this.active.get(profileId);
  }

  isActive(profileId: string, runId: string): boolean {
    return this.active.get(profileId)?.summary.id === runId;
  }

  cancel(profileId: string): boolean {
    const run = this.active.get(profileId);
    run?.cancel();
    return run !== undefined;
  }
}
