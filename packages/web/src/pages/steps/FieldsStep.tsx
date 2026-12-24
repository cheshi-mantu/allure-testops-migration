import {
  Alert,
  Autocomplete,
  Badge,
  Button,
  Card,
  Checkbox,
  Collapse,
  Grid,
  Group,
  SegmentedControl,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  allowedTargets,
  mergeSuggestedMappings,
  type FieldMapping,
  type FieldTarget,
  type FieldTargetKind,
  type CsvStepFormat,
  type TestOpsDiscovery,
  type TestRailFieldInfo,
} from "@atm/shared";
import { api } from "../../api/client";
import { CustomFieldInput, DiscoveryGate, RefreshButton } from "../../components/Discovery";
import { useProfile } from "../../components/ProfileContext";

const TARGET_LABELS: Record<FieldTargetKind, string> = {
  ignore: "Do not migrate",
  customField: "Custom field",
  tag: "Tags",
  layer: "Test layer",
  status: "Status",
  owner: "Owner",
  link: "Links",
  attachment: "Attachments (files by their address)",
  examples: "Examples of the test case (parameter sets)",
  issue: "Issues",
  description: "Description",
  precondition: "Precondition",
  expectedResult: "Expected result",
  comment: "Comment",
  scenario: "Scenario (steps)",
  scenarioExpected: "Expected results of steps",
  name: "Test case name",
  sourceId: "Case id (for reruns)",
  allureId: "Allure TestOps id (update existing case)",
  role: "Member with a role",
};

const KIND_LABELS: Record<string, string> = {
  string: "text line",
  integer: "number",
  text: "text",
  url: "URL",
  checkbox: "checkbox",
  dropdown: "dropdown",
  user: "user",
  date: "date",
  milestone: "milestone",
  steps: "steps",
  multiselect: "multi-select",
  column: "column",
  unknown: "unknown",
};

/** Targets whose values can be translated one by one. */
const VALUE_TARGETS: FieldTargetKind[] = ["customField", "tag", "layer", "status", "owner", "role", "description", "precondition", "comment"];
/** Targets that may split a free text value into several values. */
const SPLIT_TARGETS: FieldTargetKind[] = ["customField", "tag", "link", "issue", "role"];

const STEP_FORMATS: { value: CsvStepFormat; label: string }[] = [
  { value: "auto", label: "Detect automatically" },
  { value: "lines", label: "Every line is a step" },
  { value: "numbered", label: "Numbered: 1. 2. 3." },
  { value: "indented", label: "Indented: tabs or spaces make sub-steps" },
  { value: "testops", label: "Allure TestOps export: [step 1] ..." },
  { value: "regex", label: "Split by a pattern" },
  { value: "single", label: "The whole cell is one step" },
];

function defaultTarget(kind: FieldTargetKind, field: TestRailFieldInfo, testops: TestOpsDiscovery | undefined): FieldTarget {
  switch (kind) {
    case "customField":
      return { kind, name: field.label };
    case "issue":
      return { kind, integrationId: testops?.integrations.length === 1 ? testops.integrations[0]!.id : null };
    case "description":
    case "precondition":
    case "expectedResult":
      return { kind, heading: "" };
    case "role":
      return { kind, role: "" };
    default:
      return { kind } as FieldTarget;
  }
}

/** Matches source users to Allure TestOps accounts by email or name. */
function suggestOwner(label: string, email: string | undefined, testops: TestOpsDiscovery | undefined): string | null {
  const users = testops?.users ?? [];
  const lower = (s?: string) => s?.trim().toLowerCase();
  return (
    users.find((u) => email && lower(u.email) === lower(email))?.username ??
    // CSV files usually hold user names or emails directly.
    users.find((u) => lower(u.username) === lower(label) || lower(u.email) === lower(label))?.username ??
    users.find((u) => lower(u.name) === lower(label))?.username ??
    users.find((u) => email && lower(u.username) === lower(email.split("@")[0]))?.username ??
    null
  );
}

/** Explicit owner values for source users that match an Allure TestOps account. */
function ownerValues(field: TestRailFieldInfo, testops: TestOpsDiscovery | undefined, current: FieldMapping["values"]): FieldMapping["values"] {
  const values = { ...current };
  for (const option of field.options ?? []) {
    if (!Object.hasOwn(values, option.id)) {
      const username = suggestOwner(option.label, option.email, testops);
      if (username) {
        values[option.id] = username;
      }
    }
  }
  return values;
}

export function FieldsStep() {
  return (
    <DiscoveryGate>
      <FieldsEditor />
    </DiscoveryGate>
  );
}

type Filter = "all" | "migrated" | "skipped";

function FieldsEditor() {
  const { profile, update, source: testrail, testops } = useProfile();
  const discovery = testrail.data!;
  const [filter, setFilter] = useState<Filter>("all");
  // "Fix in Columns: X" links open this step with ?field=X.
  const [params] = useSearchParams();
  const focusedField = params.get("field");

  // New fields get a suggested mapping; the user's choices stay untouched.
  useEffect(() => {
    const merged = mergeSuggestedMappings(profile.fields, discovery.fields, testops.data);
    if (merged.length !== profile.fields.length) {
      const known = new Set(profile.fields.map((m) => m.source));
      const fields = new Map(discovery.fields.map((f) => [f.systemName, f]));
      update(
        (p) =>
          void (p.fields = merged.map((m) =>
            !known.has(m.source) && (m.target.kind === "owner" || m.target.kind === "role") && fields.get(m.source)?.options
              ? { ...m, values: ownerValues(fields.get(m.source)!, testops.data, m.values) }
              : m,
          )),
      );
    }
  }, [discovery.fields, profile.fields, testops.data, update]);

  const bySource = useMemo(() => new Map(profile.fields.map((m) => [m.source, m])), [profile.fields]);
  const setMapping = (source: string, change: (mapping: FieldMapping) => void) =>
    update((p) => {
      const mapping = p.fields.find((m) => m.source === source);
      if (mapping) {
        change(mapping);
      }
    });

  const visible = discovery.fields.filter((field) => {
    const mapping = bySource.get(field.systemName);
    if (!mapping) {
      return false;
    }
    return filter === "all" || (filter === "skipped") === (mapping.target.kind === "ignore");
  });
  const xml = profile.source === "xml";
  // A file source: CSV columns or XML fields.
  const csv = profile.source === "csv" || xml;
  const unit = xml ? "field" : "column";
  const nameColumns = profile.fields.filter((m) => m.target.kind === "name").map((m) => m.source);
  const xray = profile.source === "xray";
  const qase = profile.source === "qase";
  const alm = profile.source === "alm";
  const zephyr = profile.source === "zephyr";
  const gherkin = profile.source === "gherkin";
  const squad = profile.source === "squad";
  const longText = (f: TestRailFieldInfo) => ["text", "steps", "url"].includes(f.kind);
  const groups: { title: string; hint: string; fields: TestRailFieldInfo[] }[] = csv
    ? [
        {
          title: xml ? "Fields" : "Columns",
          hint: xml
            ? "In file order. A slash in a name means an element inside another one, e.g. custom/preconds. Values with a short list of options can be renamed or skipped one by one."
            : "In file order. Values with a short list of options can be renamed or skipped one by one.",
          fields: visible,
        },
      ]
    : gherkin
      ? [
          {
            title: "Steps and text",
            hint: "Steps keep their keywords. A table or a doc string (JSON, XML, text) becomes a file of its step. The background is set on the Options step.",
            fields: visible.filter(longText),
          },
          {
            title: "Tags",
            hint: "Tags of the feature, the rule and the scenario together. Tags are written in lower case.",
            fields: visible.filter((f) => ["gherkin:tags", "gherkin:exampleTags"].includes(f.systemName)),
          },
          {
            title: "Metadata in tags",
            hint: "Tags with a value: Allure labels, links and ids, and any @name:value or @name=value. Each value can be renamed or skipped.",
            fields: visible.filter((f) => /^gherkin:(allureId$|label:|link:|key:)/.test(f.systemName)),
          },
          {
            title: "File",
            hint: "The description of every case ends with the path of its file and the names of the feature, the rule and the scenario. Map the path here only to keep it in another place too.",
            fields: visible.filter((f) => f.systemName === "gherkin:file"),
          },
        ]
    : xray || squad
      ? [
          {
            title: xray ? "Xray test details" : "Zephyr Squad steps",
            hint: xray
              ? "Steps of Manual tests, definitions of Cucumber and Generic tests, preconditions, test sets and plans. The folder is mapped on the Folders step."
              : "Step, test data and expected result of every step, with the files of the steps.",
            fields: visible.filter((f) => f.systemName.startsWith(xray ? "xray:" : "squad:")),
          },
          {
            title: "Jira text",
            hint: "Rich text and comments of the test issue, converted to Markdown with their images.",
            fields: visible.filter((f) => f.systemName.startsWith("jira:") && !f.systemName.startsWith("jira:link:") && longText(f)),
          },
          {
            title: "Jira fields with a list of values",
            hint: "Each value can be renamed or skipped. Values not listed in the mapping keep their Jira name.",
            fields: visible.filter((f) => f.systemName.startsWith("jira:") && f.options !== null && !longText(f)),
          },
          {
            title: "Jira issue links",
            hint: "Issues linked to the test, by link direction. Requirements a test covers (\"tests\") fit Allure TestOps issues of a Jira integration.",
            fields: visible.filter((f) => f.systemName.startsWith("jira:link:")),
          },
          {
            title: "Other Jira fields",
            hint: "Short free text, numbers and dates.",
            fields: visible.filter((f) => f.systemName.startsWith("jira:") && !f.systemName.startsWith("jira:link:") && f.options === null && !longText(f)),
          },
        ]
      : zephyr
      ? [
          {
            title: "Test script and text",
            hint: "A test case has steps, or a plain text or BDD script: map both to the scenario. Rich text is converted to Markdown with its pictures.",
            fields: visible.filter((f) => longText(f) && !f.systemName.startsWith("zephyr:cf:") && f.systemName !== "zephyr:webLinks"),
          },
          {
            title: "Fields with a list of values",
            hint: "Status, priority, labels, component and owner. Each value can be renamed or skipped. Values not listed in the mapping keep their Zephyr name.",
            fields: visible.filter((f) => !f.systemName.startsWith("zephyr:cf:") && f.options !== null && !longText(f)),
          },
          {
            title: "Linked issues and web links",
            hint: "Jira issues by link type, and web links. Issues a test case covers fit Allure TestOps issues of a Jira integration.",
            fields: visible.filter((f) => f.systemName.startsWith("zephyr:issues:") || f.systemName === "zephyr:webLinks"),
          },
          {
            title: "Custom fields",
            hint: "Zephyr gives the values of custom fields, not their settings: the kind of each field is told by the values of the sampled test cases. Change the target if it is guessed wrong.",
            fields: visible.filter((f) => f.systemName.startsWith("zephyr:cf:")),
          },
          {
            title: "Other fields",
            hint: "Estimated time, creation date and the folder path. The folder is mapped on the Folders step.",
            fields: visible.filter((f) => f.systemName.startsWith("zephyr:") && !f.systemName.startsWith("zephyr:cf:") && !f.systemName.startsWith("zephyr:issues:") && f.systemName !== "zephyr:webLinks" && f.options === null && !longText(f)),
          },
        ]
      : [
    {
      title: "Text and steps",
      hint: "Long text becomes description, precondition or expected result; steps become the scenario.",
      fields: visible.filter(longText),
    },
    {
      title: "Fields with a list of values",
      hint: `Each value can be renamed or skipped. Values not listed in the mapping keep their ${qase ? "Qase" : alm ? "ALM" : "TestRail"} name.`,
      fields: visible.filter((f) => f.options !== null && !longText(f)),
    },
    {
      title: "Other fields",
      hint: "Short free text and numbers.",
      fields: visible.filter((f) => f.options === null && !longText(f)),
    },
      ];
  const skipped = profile.fields.filter((m) => m.target.kind === "ignore").length;

  return (
    <Stack>
      <Group justify="space-between">
        <Text c="dimmed" maw={720}>
          {csv
            ? `Choose where each ${unit} goes. Examples and counts come from all ${discovery.sampledCases} case(s) of the file.`
            : gherkin
              ? `Choose where each part of a scenario goes: steps, descriptions, tags and the metadata in tags. Examples and counts come from all ${discovery.sampledCases} scenario(s).`
            : xray
              ? `Choose where each attribute of the Xray tests goes: Xray details and every Jira field used by the tests. Examples and counts come from ${discovery.sampledCases} sampled test(s).`
              : squad
                ? `Choose where each attribute of the Zephyr Squad tests goes: the steps and every Jira field used by the tests. Examples and counts come from ${discovery.sampledCases} sampled test(s).`
              : zephyr
                ? `Choose where each attribute of the Zephyr test cases goes: script, text, statuses, priorities, linked issues and the custom fields of the project. Examples and counts come from ${discovery.sampledCases} sampled test case(s).`
              : alm
                ? `Choose where each field of the ALM tests goes: design steps, parameters, system fields and the user fields of the project, by the labels the project gave them. Examples and counts come from ${discovery.sampledCases} sampled test(s).`
              : qase
                ? `Choose where each attribute of the Qase cases goes: system fields, tags, parameters and the custom fields of the project. Examples and counts come from ${discovery.sampledCases} sampled case(s).`
                : `Choose where each TestRail field goes. Examples and counts come from ${discovery.sampledCases} sampled case(s) of the selected suites.`}
        </Text>
        <RefreshButton />
      </Group>
      {csv && nameColumns.length !== 1 && (
        <Alert color="red">
          {nameColumns.length === 0
            ? `Map one ${unit} to the test case name. The name is the only required value: nothing is imported without it, and records with an empty name are skipped.`
            : `Only one ${unit} can be the test case name; now: ${nameColumns.join(", ")}.`}
        </Alert>
      )}
      {csv && !profile.fields.some((m) => m.target.kind === "sourceId") && (
        <Alert color="yellow">
          No {unit} is the case id. Reruns then recognise cases by name, so a case renamed in the file becomes a new case. Map a {unit} with
          stable ids to "Case id" if the file has one.
        </Alert>
      )}
      <SegmentedControl
        w={420}
        value={filter}
        onChange={(value) => setFilter(value as Filter)}
        data={[
          { value: "all", label: `All (${profile.fields.length})` },
          { value: "migrated", label: `Migrated (${profile.fields.length - skipped})` },
          { value: "skipped", label: `Not migrated (${skipped})` },
        ]}
      />
      {groups
        .filter((g) => g.fields.length > 0)
        .map((group) => (
          <Stack key={group.title} gap="xs">
            <div>
              <Title order={4}>{group.title}</Title>
              <Text size="sm" c="dimmed">
                {group.hint}
              </Text>
            </div>
            {group.fields.map((field) => (
              <FieldRow
                key={field.systemName}
                focused={field.systemName === focusedField}
                field={field}
                mapping={bySource.get(field.systemName)!}
                sampled={discovery.sampledCases}
                onChange={(change) => setMapping(field.systemName, change)}
              />
            ))}
          </Stack>
        ))}
    </Stack>
  );
}

function FieldRow({
  field,
  mapping,
  sampled,
  onChange,
  focused = false,
}: {
  focused?: boolean;
  field: TestRailFieldInfo;
  mapping: FieldMapping;
  sampled: number;
  onChange: (change: (mapping: FieldMapping) => void) => void;
}) {
  const { profile, testops } = useProfile();
  const xml = profile.source === "xml";
  const [open, setOpen] = useState(false);
  const target = mapping.target;
  const showValues = field.options !== null && VALUE_TARGETS.includes(target.kind);
  const renamed = Object.keys(mapping.values).length;
  const card = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focused) {
      setOpen(true);
      card.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focused]);

  return (
    <Card
      ref={card}
      withBorder
      padding="sm"
      className="field-row"
      style={focused ? { outline: "2px solid var(--mantine-color-blue-5)", outlineOffset: 2 } : undefined}
    >
      <Grid align="flex-start">
        <Grid.Col span={{ base: 12, md: 5 }}>
          <Group gap={6}>
            <Text fw={600}>{field.label}</Text>
            <Badge size="xs" variant="light" color="gray">
              {xml && field.kind === "column" ? "field" : KIND_LABELS[field.kind]}
            </Badge>
            {field.kind === "column" && profile.csv.pathColumn === field.systemName && (
              <Tooltip label="Its levels are mapped on the Sections step">
                <Badge size="xs" variant="light" color="grape">
                  section path
                </Badge>
              </Tooltip>
            )}
            {!field.system && field.kind !== "column" && !xml && (
              <Tooltip label={profile.source === "xray" || profile.source === "squad" ? "Custom field in Jira" : profile.source === "qase" ? "Custom field in Qase" : profile.source === "alm" ? "User field of the ALM project" : profile.source === "zephyr" ? "Custom field in Zephyr" : "Custom field in TestRail"}>
                <Badge size="xs" variant="dot" color="gray">
                  custom
                </Badge>
              </Tooltip>
            )}
          </Group>
          <Text size="xs" c="dimmed" className="mono">
            {field.systemName}
          </Text>
          <Text size="xs" c={field.filledCount ? "dimmed" : "orange"} mt={4}>
            {xml
              ? field.filledCount
                ? `Filled in ${field.filledCount} of ${sampled} case(s)`
                : "Empty in every case"
              : field.kind === "column"
              ? field.filledCount
                ? `Filled in ${field.filledCount} row(s)`
                : "Empty in every row"
              : field.filledCount
                ? `Filled in ${field.filledCount} of ${sampled} ${profile.source === "gherkin" ? "" : "sampled "}${profile.source === "gherkin" ? "scenarios" : profile.source === "xray" || profile.source === "squad" ? "tests" : profile.source === "zephyr" ? "test cases" : "cases"}`
                : `Empty in all ${profile.source === "gherkin" ? "" : "sampled "}${profile.source === "gherkin" ? "scenarios" : profile.source === "xray" || profile.source === "squad" ? "tests" : profile.source === "zephyr" ? "test cases" : "cases"}`}
          </Text>
          {field.examples.length > 0 && (
            <Stack gap={2} mt={6}>
              <Text size="xs" c="dimmed">
                {field.examples.length > 1 ? `Examples from different ${field.kind === "column" && profile.source === "csv" ? "rows" : profile.source === "gherkin" ? "scenarios" : "cases"}` : "Example"}
                {field.examples.some((example) => example.includes("↵")) ? ", ↵ is a line break inside a value:" : ":"}
              </Text>
              {field.examples.map((example) => (
                <Text key={example} size="xs" lineClamp={2} className="mono">
                  “{example}”
                </Text>
              ))}
            </Stack>
          )}
          {field.options && field.options.length > 0 && !showValues && (
            <Text size="xs" c="dimmed" mt={6} lineClamp={2}>
              Values: {field.options.map((o) => o.label).join(", ")}
            </Text>
          )}
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Stack gap="xs">
            <Select
              aria-label={`Target for ${field.label}`}
              searchable
              data={allowedTargets(field)
                // Steps of an XML file carry their expected results themselves.
                .filter((kind) => (xml ? kind !== "scenarioExpected" : kind !== "attachment"))
                .map((kind) => ({ value: kind, label: TARGET_LABELS[kind] }))}
              value={target.kind}
              allowDeselect={false}
              onChange={(kind) =>
                kind &&
                onChange((m) => {
                  m.target = defaultTarget(kind as FieldTargetKind, field, testops.data);
                  if ((kind === "owner" || kind === "role") && field.options) {
                    m.values = ownerValues(field, testops.data, m.values);
                  }
                })
              }
            />
            {target.kind === "customField" && (
              <CustomFieldInput
                value={target.name}
                placeholder="Custom field name"
                required
                onChange={(name) => name && onChange((m) => void (m.target = { kind: "customField", name }))}
              />
            )}
            {(target.kind === "description" || target.kind === "precondition" || target.kind === "expectedResult") && (
              <TextInput
                placeholder="No heading"
                description="Heading above the text, useful when several fields share this target."
                value={target.heading}
                onChange={(e) => {
                  const heading = e.currentTarget.value;
                  onChange((m) => void (m.target = { kind: target.kind, heading }));
                }}
              />
            )}
            {target.kind === "issue" && (
              <Select
                placeholder={testops.data?.integrations.length ? "Issue tracker integration" : "The project has no issue tracker integration"}
                data={(testops.data?.integrations ?? []).map((i) => ({ value: String(i.id), label: i.name }))}
                value={target.integrationId ? String(target.integrationId) : null}
                error={target.integrationId ? undefined : "Issues are only linked when an integration is chosen"}
                onChange={(value) => onChange((m) => void (m.target = { kind: "issue", integrationId: value ? Number(value) : null }))}
              />
            )}
            {target.kind === "role" && (
              <Select
                placeholder="Allure TestOps role"
                data={[...new Set([...(testops.data?.roles ?? []).map((r) => r.name), ...(target.role ? [target.role] : [])])]}
                value={target.role || null}
                error={target.role ? (testops.data?.roles.some((r) => r.name === target.role) ? undefined : "This role does not exist in Allure TestOps") : "Choose a role"}
                onChange={(value) => onChange((m) => void (m.target = { kind: "role", role: value ?? "" }))}
              />
            )}
            {target.kind === "scenario" && field.kind === "column" && <StepFormatSettings />}
            {target.kind === "examples" && field.systemName === "alm:parameters" && (
              <Text size="xs" c="dimmed">
                ALM keeps one default value per parameter, so a test gets one example with the default values; the values of each run are set in ALM test sets.
              </Text>
            )}
            {target.kind === "examples" && field.systemName !== "alm:parameters" && (
              <Text size="xs" c="dimmed">
                Every combination of the parameter values becomes an example of the case; parameters of a group change together. More than 100
                combinations stay in the description as text.
              </Text>
            )}
            {target.kind === "attachment" && (
              <Text size="xs" c="dimmed">
                {profile.xml.files.download
                  ? `The files at these addresses are downloaded from ${profile.xml.files.endpoint.trim() || "the source system (set its address on the Connection step)"} and attached to the case. Addresses on other hosts stay links.`
                  : "The file holds only addresses, so they are kept as links named after the files. To attach the files themselves, turn on \"Download attached files\" on the Connection step."}
              </Text>
            )}
            {target.kind === "allureId" && (
              <Text size="xs" c="dimmed">
                {profile.source === "gherkin"
                  ? "Only when the ids in the tags are test cases of the chosen project: the case with this id is updated. For another project choose \"Do not migrate\"."
                  : `Only for files exported from this Allure TestOps project: the case with this id is updated. Leave the ${xml ? "field" : "column"} unmapped when importing into another project.`}
              </Text>
            )}
            {target.kind === "status" && (
              <Text size="xs" c="dimmed">
                Statuses must exist in the project workflow; unknown ones keep the default status.
              </Text>
            )}
            {(field.options === null || field.kind === "column") && SPLIT_TARGETS.includes(target.kind) && (
              <TextInput
                label="Split values by"
                description="E.g. a comma for “ABC-1, ABC-2”, or \n for a value per line. Leave empty to keep one value."
                w={260}
                value={mapping.separator}
                onChange={(e) => {
                  const separator = e.currentTarget.value;
                  onChange((m) => void (m.separator = separator));
                }}
              />
            )}
            {showValues && (
              <Button
                variant="subtle"
                size="compact-sm"
                leftSection={open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                onClick={() => setOpen((v) => !v)}
                w="fit-content"
              >
                {open ? "Hide" : "Edit"} values ({field.options!.length}
                {renamed ? `, ${renamed} changed` : ""})
              </Button>
            )}
          </Stack>
        </Grid.Col>
      </Grid>
      {showValues && (
        <Collapse expanded={open}>
          <ValueTable field={field} mapping={mapping} onChange={onChange} />
        </Collapse>
      )}
    </Card>
  );
}

function StepFormatSettings() {
  const { profile, update, source } = useProfile();
  const xml = profile.source === "xml";
  const steps = xml ? profile.xml.steps : profile.csv.steps;
  const detected = xml ? null : source.data?.csv?.stepFormat;
  const set = (change: (s: typeof steps) => void) =>
    update((p) => {
      change(p.source === "xml" ? p.xml.steps : p.csv.steps);
    });
  return (
    <Stack gap="xs">
      <Select
        label="Steps are written as"
        allowDeselect={false}
        data={xml ? STEP_FORMATS.map((f) => (f.value === "single" ? { ...f, label: "The whole text is one step" } : f)) : STEP_FORMATS}
        value={steps.format}
        description={
          steps.format === "auto" && detected
            ? `Detected: ${detected === "inline" ? "“Step:” markers inside one line" : (STEP_FORMATS.find((f) => f.value === detected)?.label ?? detected)}`
            : undefined
        }
        onChange={(value) => value && set((s) => void (s.format = value as CsvStepFormat))}
      />
      {steps.format === "regex" && (
        <TextInput
          label="Step pattern"
          description="Regular expression; every match starts a new step and is removed from its text. (?i) makes it case insensitive."
          placeholder="(?i)step\s*\d+[:.]"
          value={steps.stepPattern}
          onChange={(e) => {
            const value = e.currentTarget.value;
            set((s) => void (s.stepPattern = value));
          }}
          error={patternError(steps.stepPattern)}
        />
      )}
      <TextInput
        label="Expected result marker (optional)"
        description='Lines or sub-steps starting with it become the expected result of their step, e.g. (?i)expected( result)?:'
        value={steps.expectedPattern}
        onChange={(e) => {
          const value = e.currentTarget.value;
          set((s) => void (s.expectedPattern = value));
        }}
        error={patternError(steps.expectedPattern)}
      />
    </Stack>
  );
}

function patternError(pattern: string): string | undefined {
  if (!pattern) {
    return undefined;
  }
  try {
    new RegExp(pattern.replace(/^\(\?[imsu]+\)/, ""));
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid pattern";
  }
}

function ValueTable({
  field,
  mapping,
  onChange,
}: {
  field: TestRailFieldInfo;
  mapping: FieldMapping;
  onChange: (change: (mapping: FieldMapping) => void) => void;
}) {
  const { profile, testops } = useProfile();
  const target = mapping.target;
  const cfName = target.kind === "customField" ? target.name : null;
  const cfValues = useQuery({
    queryKey: ["cf-values", profile.id, cfName],
    queryFn: () => api.customFieldValues(profile.id, cfName!),
    enabled: Boolean(cfName),
  });
  const choices: string[] =
    target.kind === "customField"
      ? (cfValues.data ?? [])
      : target.kind === "layer"
        ? (testops.data?.layers ?? []).map((l) => l.name)
        : target.kind === "status"
          ? (testops.data?.statuses ?? []).map((s) => s.name)
          : target.kind === "owner" || target.kind === "role"
            ? (testops.data?.users ?? []).map((u) => u.username)
            : [];

  // Placeholders show exactly what the migration uses when a value is left empty.
  const suggestion = (label: string, email?: string) => {
    if (target.kind === "owner" || target.kind === "role") {
      return email ?? label;
    }
    if (target.kind === "layer" || target.kind === "status") {
      return choices.find((c) => c.toLowerCase() === label.toLowerCase()) ?? label;
    }
    return label;
  };

  const usernames = new Set((testops.data?.users ?? []).map((u) => u.username));
  const unknownOwner = (effective: string) =>
    (target.kind === "owner" || target.kind === "role") && testops.data?.users != null && !usernames.has(effective);

  const options = [...(field.options ?? [])].sort((a, b) => b.count - a.count);
  return (
    <Table mt="sm" verticalSpacing={4}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th>{profile.source === "csv" ? "CSV value" : profile.source === "gherkin" ? "Value in the tag" : profile.source === "xml" ? "Value in the file" : profile.source === "xray" ? "Jira or Xray value" : profile.source === "qase" ? "Qase value" : profile.source === "alm" ? "ALM value" : profile.source === "zephyr" ? "Zephyr value" : profile.source === "squad" ? "Jira or Zephyr Squad value" : "TestRail value"}</Table.Th>
          <Table.Th w={90}>In sample</Table.Th>
          <Table.Th w="45%">Allure TestOps value</Table.Th>
          <Table.Th w={90}>Skip</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {options.map((option) => {
          const has = Object.hasOwn(mapping.values, option.id);
          const value = has ? mapping.values[option.id] : undefined;
          const skipped = has && value === null;
          const placeholder = suggestion(option.label, option.email);
          return (
            <Table.Tr key={option.id}>
              <Table.Td>
                <Text size="sm">{option.label}</Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm" c={option.count ? undefined : "dimmed"}>
                  {option.count}
                </Text>
              </Table.Td>
              <Table.Td>
                <Autocomplete
                  size="xs"
                  disabled={skipped}
                  error={!skipped && unknownOwner(typeof value === "string" ? value : placeholder) ? "No Allure TestOps user with this name" : undefined}
                  data={choices}
                  placeholder={placeholder}
                  value={typeof value === "string" ? value : ""}
                  limit={50}
                  onChange={(next) =>
                    onChange((m) => {
                      if (next.trim() === "") {
                        delete m.values[option.id];
                      } else {
                        m.values[option.id] = next;
                      }
                    })
                  }
                />
              </Table.Td>
              <Table.Td>
                <Checkbox
                  aria-label={`Skip ${option.label}`}
                  checked={skipped}
                  onChange={(e) => {
                    const skip = e.currentTarget.checked;
                    onChange((m) => {
                      if (skip) {
                        m.values[option.id] = null;
                      } else {
                        delete m.values[option.id];
                      }
                    });
                  }}
                />
              </Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}
