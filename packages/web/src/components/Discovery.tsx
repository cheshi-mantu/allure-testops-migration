import { Alert, Autocomplete, Badge, Button, Group, Loader, Stack, Text } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isFileSource, sourceFileId } from "@atm/shared";
import { errorText } from "../api/client";
import { ErrorAlert } from "./Problems";
import { useProfile } from "./ProfileContext";

/**
 * Loads live data from the source and Allure TestOps for mapping screens and shows the children
 * once the data is there. Loads automatically the first time.
 */
export function DiscoveryGate({ children, needTestOps = true }: { children: ReactNode; needTestOps?: boolean }) {
  const { profile, source: testrail, testops, refreshDiscovery } = useProfile();
  const started = useRef(false);
  const sourceReady =
    isFileSource(profile.source) ? Boolean(sourceFileId(profile)) : profile.source === "qase" ? Boolean(profile.qase.scope.projectCode) : profile.source === "alm" ? Boolean(profile.alm.scope.domain && profile.alm.scope.project) : profile.source === "testops" ? profile.testopsSource.projects.length > 0 : profile.source === "xray" ? Boolean(profile.xray.scope.projectKey) : profile.source === "zephyr" ? Boolean(profile.zephyr.scope.projectKey) : profile.source === "squad" ? Boolean(profile.squad.scope.projectKey) : Boolean(profile.testrail.scope.projectId);
  const ready = sourceReady && (!needTestOps || Boolean(profile.testops.scope.projectId));

  useEffect(() => {
    if (!ready || started.current) {
      return;
    }
    started.current = true;
    const missing = !testrail.data && !testrail.isFetching ? "source" : null;
    const missingTarget = needTestOps && !testops.data && !testops.isFetching ? "testops" : null;
    if (missing && missingTarget) {
      void refreshDiscovery("both");
    } else if (missing || missingTarget) {
      void refreshDiscovery((missing ?? missingTarget)!);
    }
  }, [ready, needTestOps, testrail.data, testrail.isFetching, testops.data, testops.isFetching, refreshDiscovery]);

  if (!ready) {
    const what = profile.source === "csv" ? "the CSV file" : profile.source === "xml" ? "the XML file" : profile.source === "gherkin" ? "the feature files" : profile.source === "qase" ? "the Qase project" : profile.source === "alm" ? "the ALM project" : profile.source === "testops" ? "the projects of the source Allure TestOps" : profile.source === "xray" || profile.source === "zephyr" || profile.source === "squad" ? "the Jira project" : "the TestRail project";
    return <Alert color="yellow">Choose {what}{needTestOps ? " and the Allure TestOps project" : ""} first.</Alert>;
  }
  const loading = testrail.isFetching || (needTestOps && testops.isFetching);
  const error = testrail.error ?? (needTestOps ? testops.error : null);
  if (loading && !testrail.data) {
    return (
      <Group>
        <Loader size="sm" />
        <Text c="dimmed">
          {profile.source === "gherkin"
            ? "Reading the feature files…"
            : isFileSource(profile.source)
            ? "Reading the file…"
            : profile.source === "qase"
              ? "Reading suites, fields and sample cases from Qase…"
              : profile.source === "alm"
              ? "Reading folders, fields and sample tests from ALM…"
              : profile.source === "testops"
              ? "Reading sample cases from the source Allure TestOps…"
              : profile.source === "xray"
              ? "Reading Jira fields and sample tests from Jira and Xray…"
              : profile.source === "zephyr"
              ? "Reading folders and sample test cases from Zephyr and Jira…"
              : profile.source === "squad"
              ? "Reading Jira fields, sample tests and their steps from Jira and Zephyr Squad…"
              : "Reading projects, suites, sections, fields and sample cases…"}
        </Text>
      </Group>
    );
  }
  if (error) {
    return (
      <Stack gap="xs">
        <ErrorAlert error={error} title="Could not load data" />
        <Group>
          <Button size="xs" variant="default" onClick={() => void refreshDiscovery()}>
            Try again
          </Button>
        </Group>
      </Stack>
    );
  }
  if (!testrail.data || (needTestOps && !testops.data)) {
    return <Loader size="sm" />;
  }
  const warnings = [...testrail.data.warnings, ...(needTestOps ? (testops.data?.warnings ?? []) : [])];
  return (
    <Stack>
      {warnings.length > 0 && (
        <Alert color="yellow" title="Worth checking">
          {warnings.map((warning) => (
            <Text size="sm" key={warning}>
              {warning}
            </Text>
          ))}
        </Alert>
      )}
      {children}
    </Stack>
  );
}

export function RefreshButton() {
  const { profile, source, testops, refreshDiscovery } = useProfile();
  return (
    <Button
      variant="subtle"
      size="xs"
      leftSection={<IconRefresh size={14} />}
      loading={source.isFetching || testops.isFetching}
      onClick={() => void refreshDiscovery()}
    >
      Reload from {profile.source === "gherkin" ? "the feature files and" : isFileSource(profile.source) ? "the file and" : profile.source === "xray" ? "Jira, Xray and" : profile.source === "zephyr" ? "Zephyr, Jira and" : profile.source === "squad" ? "Jira, Zephyr Squad and" : profile.source === "qase" ? "Qase and" : profile.source === "alm" ? "ALM and" : profile.source === "testops" ? "the source and the target" : "TestRail and"} Allure TestOps
    </Button>
  );
}

/**
 * Custom field name input suggesting existing Allure TestOps fields; unknown names are created on migration.
 * With `required` the input can still be emptied while typing; left empty, it gets back the name it had on focus.
 */
export function CustomFieldInput({
  value,
  onChange,
  placeholder = "Not migrated",
  label,
  description,
  required = false,
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  placeholder?: string;
  label?: string;
  description?: string;
  required?: boolean;
}) {
  const { testops } = useProfile();
  const [text, setText] = useState(value ?? "");
  const onFocusValue = useRef(value);
  useEffect(() => {
    setText((current) => (required && current.trim() === "" ? current : (value ?? "")));
  }, [value, required]);
  const fields = testops.data?.customFields ?? [];
  const shown = text.trim() === "" ? null : text;
  const existing = fields.find((f) => f.name === shown);
  const data = [
    { group: "In this project", items: fields.filter((f) => f.inProject).map((f) => f.name) },
    { group: "Other custom fields", items: fields.filter((f) => !f.inProject).map((f) => f.name) },
  ].filter((g) => g.items.length > 0);
  return (
    <Autocomplete
      label={label}
      description={description}
      placeholder={placeholder}
      data={data}
      value={text}
      error={required && shown === null ? "Enter a custom field name" : undefined}
      onChange={(next) => {
        setText(next);
        const name = next.trim() === "" ? null : next;
        if (name !== null || !required) {
          onChange(name);
        }
      }}
      onFocus={() => {
        onFocusValue.current = value;
      }}
      onBlur={() => {
        if (required && text.trim() === "") {
          const restored = onFocusValue.current ?? value;
          setText(restored ?? "");
          if (restored !== value) {
            onChange(restored);
          }
        }
      }}
      rightSectionWidth={shown ? 64 : undefined}
      rightSection={
        shown ? (
          existing ? (
            existing.inProject ? null : (
              <Badge size="xs" variant="light" color="gray">
                add
              </Badge>
            )
          ) : (
            <Badge size="xs" variant="light" color="teal">
              new
            </Badge>
          )
        ) : null
      }
      comboboxProps={{ withinPortal: true }}
      limit={50}
      maxDropdownHeight={280}
    />
  );
}
