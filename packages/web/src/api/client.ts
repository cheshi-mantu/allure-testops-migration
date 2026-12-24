import type {
  ConnectionCheck,
  FixLink,
  NamedId,
  CsvFilePreview,
  GherkinPreview,
  XmlFilePreview,
  PlannedCase,
  Profile,
  ProfileListItem,
  RunLogEntry,
  RunSummary,
  SourceDiscovery,
  SourceType,
  StoredFileInfo,
  TestOpsDiscovery,
} from "@atm/shared";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** How to fix it, when the server knows. */
    readonly hint?: string,
    readonly fix?: FixLink,
    /** Message of the remote system, verbatim. */
    readonly detail?: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!response.ok) {
    const body = (data ?? {}) as { message?: string; hint?: string; fix?: FixLink; detail?: string };
    throw new ApiError(body.message ?? `Request failed with ${response.status}`, response.status, body.hint, body.fix, body.detail);
  }
  return data as T;
}

export interface CheckResult extends ConnectionCheck {
  /** `key` for Jira projects. */
  projects: (NamedId & { key?: string })[];
}

export const api = {
  profiles: () => request<ProfileListItem[]>("GET", "/api/profiles"),
  createProfile: (name: string, source: SourceType) => request<Profile>("POST", "/api/profiles", { name, source }),
  profile: (id: string) => request<Profile>("GET", `/api/profiles/${id}`),
  saveProfile: (profile: Profile) => request<Profile>("PUT", `/api/profiles/${profile.id}`, profile),
  deleteProfile: (id: string) => request<void>("DELETE", `/api/profiles/${id}`),
  duplicateProfile: (id: string) => request<Profile>("POST", `/api/profiles/${id}/duplicate`),
  importProfile: (profile: unknown, name?: string) => request<Profile>("POST", "/api/profiles/import", { profile, name }),
  exportUrl: (id: string, includeSecrets: boolean) => `/api/profiles/${id}/export?includeSecrets=${includeSecrets}`,

  checkTestRail: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/testrail/check`),
  checkTestOps: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/testops/check`),
  checkXray: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/xray/check`),
  checkQase: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/qase/check`),
  checkAlm: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/alm/check`),
  checkSquad: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/squad/check`),
  checkZephyr: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/zephyr/check`),
  checkTestOpsSource: (id: string) => request<CheckResult>("POST", `/api/profiles/${id}/testops-source/check`),
  testOpsSourceIntegrations: (id: string) =>
    request<{
      source: { id: number; name: string; type: string | null; projects: string[]; suggested: number | null }[];
      target: { id: number; name: string; type: string | null }[];
    }>("GET", `/api/profiles/${id}/testops-source/integrations`),
  qaseSuites: (id: string) => request<NamedId[]>("GET", `/api/profiles/${id}/qase/suites`),
  almFolders: (id: string) => request<NamedId[]>("GET", `/api/profiles/${id}/alm/folders`),
  zephyrFolders: (id: string) => request<NamedId[]>("GET", `/api/profiles/${id}/zephyr/folders`),
  checkXmlFiles: (id: string) => request<ConnectionCheck>("POST", `/api/profiles/${id}/xml/files/check`),
  testRailSuites: (id: string) => request<{ suiteMode: number; suites: NamedId[] }>("GET", `/api/profiles/${id}/testrail/suites`),
  discoverSource: (id: string) => request<SourceDiscovery>("POST", `/api/profiles/${id}/source/discover`),
  csvPreview: (id: string) => request<CsvFilePreview>("GET", `/api/profiles/${id}/csv/preview`),
  xmlPreview: (id: string) => request<XmlFilePreview>("GET", `/api/profiles/${id}/xml/preview`),
  gherkinPreview: (id: string) => request<GherkinPreview>("GET", `/api/profiles/${id}/gherkin/preview`),

  files: () => request<StoredFileInfo[]>("GET", "/api/files"),
  uploadFile: async (file: File) => {
    const response = await fetch(`/api/files?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: file,
    });
    const data = (await response.json().catch(() => ({}))) as { message?: string };
    if (!response.ok) {
      throw new ApiError(data.message ?? `Upload failed with ${response.status}`, response.status);
    }
    return data as StoredFileInfo;
  },
  deleteFile: (fileId: string) => request<void>("DELETE", `/api/files/${fileId}`),
  discoverTestOps: (id: string) => request<TestOpsDiscovery>("POST", `/api/profiles/${id}/testops/discover`),
  customFieldValues: (id: string, name: string) =>
    request<string[]>("GET", `/api/profiles/${id}/testops/cf-values?name=${encodeURIComponent(name)}`),
  preview: (id: string, caseId: string) => request<PlannedCase & { linkedCaseIds: string[] }>("POST", `/api/profiles/${id}/preview`, { caseId }),

  runs: (id: string) => request<RunSummary[]>("GET", `/api/profiles/${id}/runs`),
  startRun: (id: string, dryRun: boolean) => request<RunSummary>("POST", `/api/profiles/${id}/runs`, { dryRun }),
  clearRuns: (id: string) => request<void>("DELETE", `/api/profiles/${id}/runs`),
  cancelRun: (id: string) => request<{ cancelled: boolean }>("POST", `/api/profiles/${id}/runs/cancel`),
  runLog: (id: string, runId: string) => request<RunLogEntry[]>("GET", `/api/profiles/${id}/runs/${runId}/log`),
  runEventsUrl: (id: string, runId: string) => `/api/profiles/${id}/runs/${runId}/events`,
  runLogUrl: (id: string, runId: string) => `/api/profiles/${id}/runs/${runId}/log.txt`,
};

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
