import type { TestOpsConnection } from "@atm/shared";
import { HttpClient, HttpError, type Query, type RetryInfo } from "../http/httpClient.js";

/** Allure TestOps REST payloads, only the parts the migration uses. */

export interface ToPage<T> {
  content: T[];
  number: number;
  size: number;
  totalPages: number;
  totalElements: number;
}

export interface ToNamed {
  id: number;
  name: string;
}

export interface ToCustomField extends ToNamed {}

export interface ToCustomFieldValue {
  id?: number;
  name: string;
  customField: { id: number; name?: string };
}

export interface ToAccount {
  id?: number;
  username: string;
  email?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  /** Roles of the account in the instance, e.g. administrator; only in the answer about the own account. */
  authorities?: string[] | null;
}

/** Whether the account administers the instance: ROLE_ADMIN. */
export function isAdmin(account: ToAccount): boolean {
  return (account.authorities ?? []).some((authority) => /^(role_)?admin$/i.test(authority));
}

export interface ToTestCase {
  id: number;
  projectId: number;
  name: string;
  description?: string | null;
  precondition?: string | null;
  expectedResult?: string | null;
  deleted?: boolean;
}

export interface ToTestCasePatch {
  name?: string;
  automated?: boolean;
  description?: string;
  precondition?: string;
  expectedResult?: string;
  statusId?: number;
  workflowId?: number;
  testLayerId?: number;
  links?: { name: string; url: string; type?: string }[];
}

export interface ToAttachment {
  id: number;
  name: string;
  contentType?: string;
  contentLength?: number;
}

export interface ToComment {
  id: number;
  body: string;
}

export type ToScenarioStep =
  | { type: "body"; body: string; steps?: ToScenarioStep[]; expectedResultSteps?: ToScenarioStep[] }
  | { type: "expected_body"; body: string }
  | { type: "attachment"; attachmentId: number }
  | { type: "shared"; sharedStepId: number };

export interface ToNormalizedScenario {
  root?: { children?: number[] | null } | null;
}

export interface ToIntegration extends ToNamed {
  disabled?: boolean;
}

export interface ToTree extends ToNamed {
  fields?: ToNamed[];
}

/** An integration of the instance (issue tracker, test management system...). */
export interface ToInstanceIntegration extends ToNamed {
  info?: { name?: string; type?: string | null } | null;
}

/** An integration of a project: `id` is the integration. */
export interface ToProjectIntegration extends ToInstanceIntegration {
  disabled?: boolean;
}

export interface ToStatus extends ToNamed {
  color?: string | null;
}

export interface ToWorkflow extends ToNamed {
  statuses?: ToStatus[] | null;
}

/** Which workflow test cases of a type (manual or automated) of a project follow. */
export interface ToWorkflowSchema {
  id: number;
  projectId?: number;
  type: string;
  workflow: ToWorkflow;
}

/** A test case with everything the case page shows, in one answer. */
export interface ToTestCaseOverview {
  id: number;
  projectId: number;
  name: string;
  description?: string | null;
  precondition?: string | null;
  expectedResult?: string | null;
  automated?: boolean | null;
  deleted?: boolean | null;
  status?: ToNamed | null;
  workflow?: ToWorkflow | null;
  layer?: ToNamed | null;
  tags?: ToNamed[] | null;
  links?: { name?: string | null; url: string; type?: string | null }[] | null;
  issues?: { id?: number; integrationId?: number | null; name: string; url?: string | null }[] | null;
  testKeys?: { id?: number; integrationId?: number | null; name: string; url?: string | null }[] | null;
  customFields?: { id?: number; name: string; customField: ToNamed }[] | null;
  members?: { id?: number; name: string; role?: ToNamed | null }[] | null;
  examples?: { id?: number; parameters?: { name: string; value: string }[] | null }[] | null;
  createdBy?: string | null;
  createdDate?: number | null;
}

/** One step of a scenario as Allure TestOps lists it: steps refer to their children by id. */
export interface ToNormalizedStep {
  id: number;
  body?: string | null;
  /** Id of the step that holds the expected result as its children. */
  expectedResultId?: number | null;
  attachmentId?: number | null;
  sharedStepId?: number | null;
  children?: number[] | null;
}

export interface ToNormalizedScenarioFull extends ToNormalizedScenario {
  scenarioSteps?: Record<string, ToNormalizedStep> | null;
  attachments?: Record<string, { id: number; name?: string | null; contentType?: string | null }> | null;
  /** Shared steps the scenario calls, by id, with their name in `body`. */
  sharedSteps?: Record<string, ToNormalizedStep & { name?: string | null }> | null;
  sharedStepScenarioSteps?: Record<string, ToNormalizedStep> | null;
  sharedStepAttachments?: Record<string, { id: number; name?: string | null; contentType?: string | null }> | null;
}

const PAGE_SIZE = 100;

export class TestOpsClient {
  readonly http: HttpClient;

  constructor(connection: TestOpsConnection, http?: HttpClient, onRetry?: (info: RetryInfo) => void) {
    this.http =
      http ??
      new HttpClient({
        baseUrl: connection.endpoint,
        insecureTls: connection.insecureTls,
        headers: { Authorization: `Api-Token ${connection.apiToken}` },
        onRetry,
      });
  }

  get endpoint(): string {
    return this.http.baseUrl;
  }

  testCaseUrl(projectId: number, testCaseId: number): string {
    return `${this.http.baseUrl}project/${projectId}/test-cases/${testCaseId}`;
  }

  /** Reads all pages of a Spring style paged endpoint; also accepts plain arrays. */
  async all<T>(path: string, query: Query = {}, maxPages = 1000, pageSize = PAGE_SIZE): Promise<T[]> {
    const items: T[] = [];
    for (let page = 0; page < maxPages; page++) {
      const response = await this.http.get<ToPage<T> | T[]>(path, { ...query, page, size: pageSize });
      if (Array.isArray(response)) {
        return response;
      }
      items.push(...(response?.content ?? []));
      if (!response || page + 1 >= (response.totalPages ?? 0) || (response.content ?? []).length === 0) {
        break;
      }
    }
    return items;
  }

  // ------------------------------------------------------------------ reading a project (source)

  /** Ids, names and the automated flag of the test cases of a project, automated and manual. */
  async testCaseIds(projectId: number): Promise<{ id: number; name: string; automated?: boolean | null }[]> {
    return this.all<{ id: number; name: string; automated?: boolean | null }>("api/rs/testcase/__search", { projectId, rql: "true", sort: "id,asc" });
  }

  overview(testCaseId: number): Promise<ToTestCaseOverview> {
    return this.http.get<ToTestCaseOverview>(`api/rs/testcase/${testCaseId}/overview`);
  }

  scenario(testCaseId: number): Promise<ToNormalizedScenarioFull> {
    return this.http.get<ToNormalizedScenarioFull>(`api/rs/testcase/${testCaseId}/step`);
  }

  sharedStepScenario(sharedStepId: number): Promise<ToNormalizedScenarioFull> {
    return this.http.get<ToNormalizedScenarioFull>(`api/rs/sharedstep/${sharedStepId}/step`);
  }

  sharedStep(sharedStepId: number): Promise<ToNamed> {
    return this.http.get<ToNamed>(`api/rs/sharedstep/${sharedStepId}`);
  }

  testCaseAttachmentContent(attachmentId: number): Promise<{ data: Buffer; contentType: string | null; fileName: string | null }> {
    return this.http.bytes(`api/rs/testcase/attachment/${attachmentId}/content`);
  }

  sharedStepAttachmentContent(attachmentId: number): Promise<{ data: Buffer; contentType: string | null; fileName: string | null }> {
    return this.http.bytes(`api/rs/sharedstep/attachment/${attachmentId}/content`);
  }

  /** Integrations of the instance. */
  instanceIntegrations(): Promise<ToInstanceIntegration[]> {
    return this.all<ToInstanceIntegration>("api/rs/integration");
  }

  /** Integrations a project uses, enabled or not. */
  projectIntegrations(projectId: number): Promise<ToProjectIntegration[]> {
    return this.all<ToProjectIntegration>(`api/rs/integration/project/${projectId}`);
  }

  /** Adds an integration of the instance to a project, with no project settings. */
  addIntegrationToProject(projectId: number, integrationId: number): Promise<unknown> {
    return this.http.json("POST", "api/rs/integration/project", { body: { projectId, integrationId } });
  }

  workflows(): Promise<ToWorkflow[]> {
    return this.all<ToWorkflow>("api/rs/workflow");
  }

  /** Statuses of the instance, or of one workflow. */
  allStatuses(workflowId?: number): Promise<ToStatus[]> {
    return this.all<ToStatus>("api/rs/status", workflowId === undefined ? {} : { workflowId });
  }

  createStatus(name: string, color: string): Promise<ToStatus> {
    return this.http.json<ToStatus>("POST", "api/rs/status", { body: { name, color } });
  }

  createWorkflow(name: string, statusIds: number[]): Promise<ToWorkflow> {
    return this.http.json<ToWorkflow>("POST", "api/rs/workflow", { body: { name, statuses: statusIds.map((id) => ({ id })) } });
  }

  /** Replaces the statuses of a workflow. */
  setWorkflowStatuses(workflowId: number, statusIds: number[]): Promise<ToWorkflow> {
    return this.http.json<ToWorkflow>("PATCH", `api/rs/workflow/${workflowId}`, { body: { statuses: statusIds.map((id) => ({ id })) } });
  }

  workflowSchemas(projectId: number): Promise<ToWorkflowSchema[]> {
    return this.all<ToWorkflowSchema>("api/rs/workflowschema", { projectId });
  }

  createWorkflowSchema(projectId: number, workflowId: number, type: string): Promise<ToWorkflowSchema> {
    return this.http.json<ToWorkflowSchema>("POST", "api/rs/workflowschema", { body: { projectId, workflowId, type } });
  }

  setWorkflowSchema(schemaId: number, workflowId: number): Promise<ToWorkflowSchema> {
    return this.http.json<ToWorkflowSchema>("PATCH", `api/rs/workflowschema/${schemaId}`, { body: { workflowId } });
  }

  createProject(name: string): Promise<ToNamed> {
    return this.http.json<ToNamed>("POST", "api/rs/project", { body: { name } });
  }

  // ------------------------------------------------------------------ account & projects

  me(): Promise<ToAccount> {
    return this.http.get<ToAccount>("api/uaa/account/me");
  }

  projects(): Promise<ToNamed[]> {
    return this.all<ToNamed>("api/rs/project");
  }

  project(projectId: number): Promise<ToNamed> {
    return this.http.get<ToNamed>(`api/rs/project/${projectId}`);
  }

  /** Users visible to the token. Needs administrator rights on most instances. */
  accounts(): Promise<ToAccount[]> {
    return this.all<ToAccount>("api/uaa/account", {}, 50);
  }

  // ------------------------------------------------------------------ reference data

  /** Custom fields bound to a project. */
  async projectCustomFields(projectId: number): Promise<ToCustomField[]> {
    const bindings = await this.all<{ id: number; name: string; customField?: ToCustomField | null }>(`api/rs/project/${projectId}/cf`);
    return bindings.map((binding) => ({
      id: binding.customField?.id ?? binding.id,
      name: binding.customField?.name ?? binding.name,
    }));
  }

  /** Global custom fields matching a query. */
  async suggestCustomFields(query: string): Promise<ToCustomField[]> {
    const page = await this.http.get<ToPage<ToCustomField>>("api/rs/cf/suggest", { query, page: 0, size: 500 });
    return page?.content ?? [];
  }

  /**
   * Values of a custom field matching a query, lightweight (no test case counts). Global fields on
   * big instances have many thousands of values, so callers look values up instead of listing them all.
   */
  async suggestCustomFieldValues(customFieldId: number, query = "", size = 100, projectId?: number): Promise<ToNamed[]> {
    const page = await this.http.get<ToPage<ToNamed> | ToNamed[]>("api/rs/cfv/suggest", { customFieldId, query, projectId, page: 0, size });
    return Array.isArray(page) ? page : (page?.content ?? []);
  }

  /** Which of the given values already exist for a custom field. */
  async existingCustomFieldValues(customFieldId: number, values: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    for (const value of values) {
      const matches = await this.suggestCustomFieldValues(customFieldId, value, 50);
      if (matches.some((m) => m.name === value)) {
        found.add(value);
      }
    }
    return found;
  }

  createCustomField(name: string): Promise<ToCustomField> {
    return this.http.json<ToCustomField>("POST", "api/rs/cf", { body: { name } });
  }

  addCustomFieldsToProject(projectId: number, ids: number[]): Promise<void> {
    return this.http.json<void>("POST", "api/rs/cfproject/add-to-project", { query: { projectId }, body: { ids } });
  }

  layers(): Promise<ToNamed[]> {
    return this.all<ToNamed>("api/rs/testlayer");
  }

  createLayer(name: string): Promise<ToNamed> {
    return this.http.json<ToNamed>("POST", "api/rs/testlayer", { body: { name } });
  }

  statuses(): Promise<ToNamed[]> {
    return this.all<ToNamed>("api/rs/status");
  }

  async integrations(projectId: number): Promise<ToIntegration[]> {
    const all = await this.all<ToIntegration>(`api/rs/integration/project/${projectId}`);
    return all.filter((integration) => !integration.disabled);
  }

  trees(projectId: number): Promise<ToTree[]> {
    return this.all<ToTree>("api/rs/tree", { projectId });
  }

  createTree(projectId: number, name: string, customFieldIds: number[]): Promise<ToTree> {
    return this.http.json<ToTree>("POST", "api/rs/tree", {
      body: { name, projectId, fields: customFieldIds.map((id) => ({ id })) },
    });
  }

  // ------------------------------------------------------------------ test cases

  async findTestCaseByTag(projectId: number, tag: string): Promise<ToTestCase | null> {
    const rql = `tag = "${tag.replace(/"/g, '\\"')}"`;
    const page = await this.http.get<ToPage<ToTestCase>>("api/rs/testcase/__search", { projectId, rql, page: 0, size: 2 });
    return page?.content?.[0] ?? null;
  }

  getTestCase(testCaseId: number): Promise<ToTestCase> {
    return this.http.get<ToTestCase>(`api/rs/testcase/${testCaseId}`);
  }

  createTestCase(projectId: number, name: string): Promise<ToTestCase> {
    return this.http.json<ToTestCase>("POST", "api/rs/testcase", { body: { projectId, name } });
  }

  updateTestCase(testCaseId: number, patch: ToTestCasePatch): Promise<ToTestCase> {
    return this.http.json<ToTestCase>("PATCH", `api/rs/testcase/${testCaseId}`, { body: patch });
  }

  setTags(testCaseId: number, tags: string[]): Promise<unknown> {
    return this.http.json("POST", `api/rs/testcase/${testCaseId}/tag`, { body: tags.map((name) => ({ name })) });
  }

  getCustomFieldValues(testCaseId: number): Promise<ToCustomFieldValue[]> {
    return this.http.get<ToCustomFieldValue[]>(`api/rs/testcase/${testCaseId}/cfv`);
  }

  setCustomFieldValues(testCaseId: number, values: ToCustomFieldValue[]): Promise<unknown> {
    return this.http.json("POST", `api/rs/testcase/${testCaseId}/cfv`, { body: values });
  }

  setIssues(testCaseId: number, issues: { name: string; integrationId: number }[]): Promise<unknown> {
    return this.http.json("POST", `api/rs/testcase/${testCaseId}/issue`, { body: issues });
  }

  /** Test keys of a test case: keys in test management systems connected through integrations. */
  testKeys(testCaseId: number): Promise<{ name: string; integrationId?: number | null }[]> {
    return this.http.get(`api/rs/testcase/${testCaseId}/testkey`);
  }

  /** Replaces all test keys of a test case. */
  setTestKeys(testCaseId: number, keys: { name: string; integrationId: number }[]): Promise<unknown> {
    return this.http.json("POST", `api/rs/testcase/${testCaseId}/testkey`, { body: keys });
  }

  /** Replaces the examples of a test case: sets of parameter values the case runs with. */
  setExamples(testCaseId: number, examples: { name: string; value: string }[][]): Promise<unknown> {
    return this.http.json("POST", `api/rs/testcase/${testCaseId}/example`, { body: examples });
  }

  /** Replaces the members of a test case. Role -1 is the owner role. */
  setMembers(testCaseId: number, members: { name: string; role: { id: number } }[]): Promise<unknown> {
    return this.http.json("POST", `api/rs/testcase/${testCaseId}/members`, { body: members });
  }

  /** Member roles such as Owner or Reviewer. */
  async roles(): Promise<ToNamed[]> {
    const response = await this.http.get<ToNamed[] | ToPage<ToNamed>>("api/rs/role");
    return Array.isArray(response) ? response : (response?.content ?? []);
  }

  comments(testCaseId: number): Promise<ToComment[]> {
    return this.all<ToComment>("api/rs/comment", { testCaseId });
  }

  addComment(testCaseId: number, body: string): Promise<ToComment> {
    return this.http.json<ToComment>("POST", "api/rs/comment", { body: { testCaseId, body } });
  }

  testCaseAttachments(testCaseId: number): Promise<ToAttachment[]> {
    return this.all<ToAttachment>("api/rs/testcase/attachment", { testCaseId });
  }

  /** New content for a file that is already there; its id stays, so steps that show it need no change. */
  replaceTestCaseAttachmentContent(attachmentId: number, name: string, data: Buffer, contentType: string): Promise<void> {
    return this.http.upload<void>(`api/rs/testcase/attachment/${attachmentId}/content`, {}, [{ field: "file", name, data, contentType }], "PUT");
  }

  async uploadTestCaseAttachment(testCaseId: number, name: string, data: Buffer, contentType: string): Promise<ToAttachment> {
    const result = await this.http.upload<ToAttachment[]>("api/rs/testcase/attachment", { testCaseId }, [
      { field: "file", name, data, contentType },
    ]);
    const attachment = result?.[0];
    if (!attachment) {
      throw new Error(`Allure TestOps did not return the uploaded attachment ${name}`);
    }
    return attachment;
  }

  async clearScenario(testCaseId: number): Promise<void> {
    const scenario = await this.http.get<ToNormalizedScenario>(`api/rs/testcase/${testCaseId}/step`);
    for (const stepId of scenario?.root?.children ?? []) {
      await this.http.json("DELETE", `api/rs/testcase/step/${stepId}`);
    }
  }

  setScenario(testCaseId: number, steps: ToScenarioStep[]): Promise<void> {
    return this.http.json<void>("POST", `api/rs/testcase/${testCaseId}/scenario`, { query: { v2: true }, body: { steps } });
  }

  // ------------------------------------------------------------------ shared steps

  async findSharedStep(projectId: number, name: string): Promise<ToNamed | null> {
    const page = await this.http.get<ToPage<ToNamed>>("api/rs/sharedstep", { projectId, search: name, archived: false, page: 0, size: 50 });
    return (page?.content ?? []).find((step) => step.name === name) ?? null;
  }

  createSharedStep(projectId: number, name: string): Promise<ToNamed> {
    return this.http.json<ToNamed>("POST", "api/rs/sharedstep", { body: { projectId, name } });
  }

  async clearSharedStepScenario(sharedStepId: number): Promise<void> {
    const scenario = await this.http.get<ToNormalizedScenario>(`api/rs/sharedstep/${sharedStepId}/step`);
    for (const stepId of scenario?.root?.children ?? []) {
      await this.http.json("DELETE", `api/rs/sharedstep/step/${stepId}`);
    }
  }

  setSharedStepScenario(sharedStepId: number, steps: ToScenarioStep[]): Promise<void> {
    return this.http.json<void>("POST", `api/rs/sharedstep/${sharedStepId}/scenario`, { body: { steps } });
  }

  sharedStepAttachments(sharedStepId: number): Promise<ToAttachment[]> {
    return this.all<ToAttachment>("api/rs/sharedstep/attachment", { sharedStepId });
  }

  /** New content for a file that is already there; its id stays, so steps that show it need no change. */
  replaceSharedStepAttachmentContent(attachmentId: number, name: string, data: Buffer, contentType: string): Promise<void> {
    return this.http.upload<void>(`api/rs/sharedstep/attachment/${attachmentId}/content`, {}, [{ field: "file", name, data, contentType }], "PUT");
  }

  async uploadSharedStepAttachment(sharedStepId: number, name: string, data: Buffer, contentType: string): Promise<ToAttachment> {
    const result = await this.http.upload<ToAttachment[]>("api/rs/sharedstep/attachment", { sharedStepId }, [
      { field: "file", name, data, contentType },
    ]);
    const attachment = result?.[0];
    if (!attachment) {
      throw new Error(`Allure TestOps did not return the uploaded attachment ${name}`);
    }
    return attachment;
  }
}

export function isNotFound(error: unknown): boolean {
  return error instanceof HttpError && error.status === 404;
}
