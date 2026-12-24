/**
 * What a Gherkin tag says. Allure adapters write metadata into tags (`@allure.label.severity:critical`,
 * `@OWNER=jane`, `@EPIC:Web`, `@allure.issue.UI-1:https://...`), other tools write `@key:value` or `@key=value`.
 * Every kind becomes a field of its own that can be mapped; everything else is a plain tag.
 */
export type TagMeaning =
  | { kind: "tag"; tag: string }
  | { kind: "allureId"; tag: string; value: string }
  | { kind: "label"; tag: string; name: string; value: string }
  | { kind: "link"; tag: string; type: LinkType; name: string | null; value: string }
  | { kind: "key"; tag: string; name: string; value: string };

export type LinkType = "issue" | "tms" | "link";

const SEVERITIES = new Set(["blocker", "critical", "normal", "minor", "trivial"]);
const ID_LABELS = new Set(["allure_id", "as_id"]);
const LINK_TYPES: Record<string, LinkType> = { issue: "issue", issues: "issue", tms: "tms", tmslink: "tms", link: "link" };

export function readTag(raw: string): TagMeaning {
  const tag = raw.replace(/^@/, "");
  const id = /^(?:allure\.id|allure_id|as_id)[:=](.+)$/i.exec(tag);
  if (id) {
    return { kind: "allureId", tag, value: id[1]! };
  }
  const label = /^allure\.label\.([^:=]+)[:=](.+)$/i.exec(tag);
  if (label) {
    return ID_LABELS.has(label[1]!.toLowerCase()) ? { kind: "allureId", tag, value: label[2]! } : { kind: "label", tag, name: label[1]!, value: label[2]! };
  }
  const allureLink = /^allure\.(issue|tms|link)(?:\.([^:=]+))?[:=](.+)$/i.exec(tag);
  if (allureLink) {
    return { kind: "link", tag, type: LINK_TYPES[allureLink[1]!.toLowerCase()]!, name: allureLink[2] ?? null, value: allureLink[3]! };
  }
  const link = /^(issues?|tmslink|tms|link)(?:\.([^:=]+))?[:=](.+)$/i.exec(tag);
  if (link) {
    return { kind: "link", tag, type: LINK_TYPES[link[1]!.toLowerCase()]!, name: link[2] ?? null, value: link[3]! };
  }
  const known = /^(severity|owner|epic|feature|story)[:=](.+)$/i.exec(tag);
  if (known) {
    return { kind: "label", tag, name: known[1]!.toLowerCase(), value: known[2]! };
  }
  if (SEVERITIES.has(tag.toLowerCase())) {
    return { kind: "label", tag, name: "severity", value: tag.toLowerCase() };
  }
  const key = /^([\p{L}][\p{L}\p{N}_.-]*)[:=](.+)$/u.exec(tag);
  return key ? { kind: "key", tag, name: key[1]!, value: key[2]! } : { kind: "tag", tag };
}
