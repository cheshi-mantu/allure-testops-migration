/** Parts of the settings of a project a copy between two Allure TestOps instances can take over, in the order they are written. */
export const SETTINGS_SECTIONS = [
  { key: "project", label: "Project settings", description: "Description, automatic closing of launches, live documentation, project properties, labels, release statuses and workflows, cleanup rules, what an upload updates in test cases" },
  { key: "customFields", label: "Custom fields", description: "Fields of the project with their values, required, locked and default value, and the mapping of result labels to fields" },
  { key: "trees", label: "Trees", description: "Trees of test cases" },
  { key: "workflows", label: "Workflows", description: "Workflows of manual and automated test cases, with their statuses" },
  { key: "environments", label: "Environments", description: "Mapping of environment keys in results to environment variables" },
  { key: "testLayers", label: "Test layers", description: "Mapping of layer keys in results to test layers" },
  { key: "roles", label: "Roles", description: "Mapping of member keys in results to roles" },
  { key: "categories", label: "Error categories", description: "Categories of errors and the rules that find them, shared and of the project" },
  { key: "integrations", label: "Integrations", description: "Project settings of integrations, mapping of issues and test keys, export. Uses the integrations chosen on the Projects step" },
  { key: "webhooks", label: "Webhooks", description: "Created turned off, so that the new project does not send events until you turn them on" },
  { key: "dashboards", label: "Dashboards", description: "Dashboards with their widgets" },
  { key: "access", label: "Access", description: "Public or private project, groups and users with their permission sets. Only users who exist in the target" },
  { key: "filters", label: "Shared filters", description: "Filters of test cases, launches and results shared with the project" },
] as const;

export type SettingsSectionKey = (typeof SETTINGS_SECTIONS)[number]["key"];
export const SETTINGS_SECTION_KEYS = SETTINGS_SECTIONS.map((section) => section.key) as [SettingsSectionKey, ...SettingsSectionKey[]];

/** What a run did, or on a dry run would do, with one section of the settings of one project. */
export interface SettingsSectionResult {
  key: SettingsSectionKey;
  /** Entries created for the whole target instance, e.g. custom fields or roles. */
  shared: number;
  created: number;
  updated: number;
  removed: number;
  /** Already the same in the target. */
  same: number;
  /** Left for the user to set by hand. */
  manual: number;
  failed: number;
}

export interface SettingsProjectResult {
  sourceName: string;
  targetName: string;
  sections: SettingsSectionResult[];
}
