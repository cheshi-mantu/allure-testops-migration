# AGENTS.md

Guide for coding agents (and people) who extend this tool with a new source, or build another migration into Allure TestOps from a different test management system (TMS). It covers the ground rules, the technology, the architecture, the Allure TestOps REST API as a migration uses it, and how to test.

## Ground rules

- The repository is public. Allure TestOps is a closed source commercial product: rely only on the behaviour of its public REST API. In code, comments, docs and UI mention only public API paths and fields. No guesses about its database, internal services, server classes or internal logic. Do not use endpoints hidden from the API documentation, even if the web application calls them.
- Secrets (API tokens, passwords, keys, session cookies) stay on the server of the tool. The browser gets a mask (`********`); profile exports leave secrets out unless the user opts in.
- Every problem a user can meet must say what happened, why, and where to fix it (a link to the step and field). Raw server answers go to a `detail` for support, never instead of an explanation.
- UI and log texts: plain English, short sentences, no em dashes. Say "Line 12" for file records and the source id (for example "C123") for cases from a TMS, so people can find the record.
- Migration must be safe to run again: a rerun updates what an earlier run created and never duplicates it.

## Technology

| Part | Choice | Why |
|---|---|---|
| Runtime | Node.js 22.12+, TypeScript, ES modules | One language for server, UI and shared types |
| Monorepo | npm workspaces: `shared`, `server`, `web`, `mocks` | Shared schema and types without publishing packages |
| Validation | zod 4 (`packages/shared`) | One schema for profiles, defaults, import and export |
| Server | Fastify 5, `@fastify/static` | Small, fast, serves the API and the built UI |
| HTTP client | undici `fetch` behind `server/src/http/httpClient.ts` | Retries, `Retry-After`, timeouts, optional insecure TLS, shared rate limiter |
| HTML to Markdown | turndown | Source rich text becomes Allure TestOps Markdown |
| UI | React 19, Mantine 9, TanStack Query 5, react-router 7, Vite | Forms and tables with little code, cached server state |
| Tests | Vitest 5, fake servers in `packages/mocks` | Runs TypeScript and ESM directly; end-to-end runs without real servers |
| Delivery | Docker image (`node:22-alpine`), data in a volume | One command for end users, nothing to install |

Commands (run from the repository root; Vitest aliases the workspace packages to their sources, from a package folder it would pick stale builds):

```bash
npm install
npm run build        # shared, server, web, mocks
npm run typecheck
npm test             # unit and end-to-end tests against the fake servers
npm run dev:mocks    # fake TestRail :4001, fake Allure TestOps :4002 (ports via TESTRAIL_PORT, TESTOPS_PORT)
npm run dev:server   # API and UI on :8080 (PORT), data in ./.data (DATA_DIR)
npm run dev:web      # optional UI with hot reload on :5173
```

Containers: `docker compose -f dev-compose.yml up --build` (app and fake servers), `docker compose -f dev-compose.yml run --rm --build tests` (tests). End users run `docker-compose.yml` with the published image. The release workflow publishes the image only when a GitHub release is published.

## Repository map

```
packages/
  shared/src/profile.ts     profile schema: connections, scope, structure, field mappings, options, secret paths
  shared/src/api.ts         API types: discovery, PlannedCase, PlannedStep, run summary, problems
  shared/src/structure.ts   section path to per-level custom fields
  shared/src/runs.ts        what a run used (source, project, tag prefix) and how it differs from the profile
  server/src/index.ts       Fastify app, static UI, DATA_DIR, HOST, ALLOWED_HOSTS
  server/src/routes/        REST API for the UI
  server/src/storage/       profiles, uploaded files, runs and logs as JSON files under DATA_DIR
  server/src/http/          HttpClient (credentials only go to the configured host, also across redirects), RateLimiter, guard.ts (allowed Host names, cross-site requests, security headers)
  server/src/testops/       Allure TestOps client and project discovery
  server/src/testrail/      TestRail client, discovery, field and section handling
  server/src/jira/          Jira Cloud REST v3 client, Jira types, wiki markup, and JiraCatalog: the Jira fields, links and comments of tests kept as issues (Xray, Zephyr Squad)
  server/src/xray/          Xray Cloud (GraphQL) client, catalog of Xray attributes on top of JiraCatalog, transform, discovery
  server/src/squad/         old Zephyr Squad: ZAPI client signing every request (JWT with the query string hash), catalog of steps on top of JiraCatalog, transform, files of issues and steps, discovery, detailed log
  server/src/qase/          Qase REST v1 client paced for the workspace rate limit, field catalog, transform, files and shared steps, discovery
  server/src/zephyr/        Zephyr Cloud REST API v2 client (Zephyr and Zephyr Essential, paced, offset paging), field catalog with custom field kinds told by values, transform, files and pictures, called test cases, discovery, detailed log
  server/src/alm/           OpenText ALM REST client (cookie session, logging in again on 401, logout), field catalog from the project customization, transform, files, called tests, discovery
  server/src/fromtestops/    another Allure TestOps as the source: reading a case (overview, normalized scenario, comments, files, shared steps) and the one to one transform; settings/ copies the settings of a project
  server/src/csv/           CSV reading, column suggestions, grouping rows into cases, step parsing, transform
  server/src/xml/           generic XML reading (read.ts) and the XML source on top of the CSV table model (source.ts)
  server/src/gherkin/       feature files as a source: archive.ts (ZIP or one file), tags.ts (what a tag says), outline.ts (rows of Examples as scenarios), source.ts (cases, keys, fields, transform, preview)
  server/src/convert/       TestRail case to PlannedCase (pure), text and markup conversion
  server/src/engine/        sources, runner (dry run and migration), writer, target lookups, problems
  web/src/pages/steps/      one React component per wizard step
  mocks/src/                fake TestRail and Allure TestOps with failure injection
```

## How a migration works

1. **Profile.** Everything the user configures is one zod-validated `Profile`: source type, connections, scope, structure mapping, field mappings, options. It is saved under `DATA_DIR/profiles` and can be exported and imported as JSON.
2. **Discovery.** The tool reads the source (fields with filled counts, examples and distinct values; sections; sample cases) and the target project (custom fields, layers, statuses, roles, users, integrations, trees). Mapping screens show both, so users map real values, not guesses.
3. **Transform.** A pure function turns one source record into a `PlannedCase` plus `notes` (things that will not migrate as the user may expect). The same function backs the Preview step, the dry run and the migration, so what the user previews is what gets written.
4. **Dry run.** Converts every case without writing, checks the target (fields and values that will be created, missing statuses, users and roles) and lists the problems with fix links.
5. **Migration.** Prepares structure custom fields and the tree, then writes cases in parallel (`options.concurrency`, 1 to 16, default 2). Cases that failed on the server side get one more attempt at the end, one at a time. A last pass rewrites cases whose text links to cases migrated later.
6. **Run record.** Each run stores a summary (counters, phase, problems, the source, project and tag prefix it used) and a log with source ids and target ids, under `DATA_DIR/runs/<profileId>`.

### Contracts a source implements

`server/src/engine/sources.ts`:

```ts
interface SourceCase { key: string; title: string; line?: number }  // key: stable source id; line: for file sources
interface PreparedSource<C extends SourceCase> {
  name: string;
  assets: SourceAssets;                     // attachment downloads and shared steps; noAssets for plain files
  readCases(log, isCancelled): Promise<C[]>;
  transform(testCase: C): { planned: PlannedCase; linkedCaseIds: string[] };
  testrail: TestRailClient | null;          // a source client, for rate limit reporting
}
```

`PlannedCase` (`shared/src/api.ts`) is the source-neutral description of one Allure TestOps test case: `sourceId`, `sourceUrl`, optional `allureId` (update this existing case), `name`, `description`, `precondition`, `expectedResult` (Markdown), `tags`, `customFields` (field name to values), `layer`, `status`, `owner`, `members` (`{ name, role }`), `links`, `issues` (`{ key, integrationId }`), `comments`, `attachments`, `scenario` (`PlannedStep[]`: steps with nested steps, data, expected result and attachments, or a shared step reference), `notes`.

### Adding a new source (for example qTest, TestLink, Azure Test Plans)

The Xray Cloud source (`server/src/xray`) is the most complete example: two systems behind one source (Jira for the issue, Xray for the test details), a field catalog that turns every attribute into a mappable field with values and examples, conversion of the source markup, attachments from two places, and called tests as shared steps.

1. `shared/src/profile.ts`: add the source to `SOURCES`, a connection schema (mark secret fields in `SECRET_PATHS`), a scope schema, and default options in `shared/src/defaults.ts` (for example a migration tag prefix named after the source).
2. `server/src/<source>/client.ts`: a client on top of `HttpClient` with the source's paging, auth and a `RateLimiter` if the source limits requests. Report waits through `onRetry` so long pauses show in the run log.
3. `server/src/<source>/discovery.ts`: return `SourceDiscovery` (fields with `filledCount`, `examples`, `options` or distinct values, suggested targets; structure; warnings). Suggest mappings, but never guess silently: the user must be able to see and change every suggestion.
4. A pure transform to `PlannedCase` with unit tests on real-world shaped samples. Put anything lossy into `notes` with a `code`, a one-line `summary`, a `hint` and a `fix` link.
5. `SourceAssets` for attachments (download by source id) and shared steps, if the source has them.
6. Register the source in `prepareSource` (`server/src/engine/sources.ts`), add its wizard steps in `web/src/pages/ProfilePage.tsx`, extend `explain` and `serviceOf` in `server/src/engine/problems.ts` for its error messages.
7. A fake server in `packages/mocks` with a synthetic project, and an end-to-end test that migrates it into the fake Allure TestOps and runs it twice (the second run must only update).

## Allure TestOps REST API for migrations

All paths are relative to the instance URL, for example `https://testops.example.com/`.

### Access and conventions

- Auth: header `Authorization: Api-Token <token>` on every request. Check the token with `GET api/uaa/account/me`. The token's user needs rights to edit test cases in the target project; creating custom fields and trees may need project or instance administrator rights; listing users usually needs administrator rights (the tool then lets users type names).
- Paging: Spring style. Query `page` (0-based), `size`, optional `sort` (`id,asc`); answer `{ content, number, size, totalPages, totalElements }`. Some endpoints return a plain array: accept both.
- JSON in and out. Attachments are `multipart/form-data` with the file in the field `file`.
- Test case link for people: `<instance>/project/{projectId}/test-cases/{testCaseId}`.

### Reading the target project (discovery)

| What | Request |
|---|---|
| Projects | `GET api/rs/project`, `GET api/rs/project/{id}` |
| Custom fields bound to the project | `GET api/rs/project/{projectId}/cf` (items carry `customField { id, name }`) |
| All custom fields | `GET api/rs/cf/suggest?query=&page=0&size=500` |
| Values of a custom field | `GET api/rs/cfv/suggest?customFieldId=&projectId=&query=&size=` (look values up by query; global fields can have many thousands) |
| Test layers | `GET api/rs/testlayer` |
| Statuses | `GET api/rs/status` |
| Member roles | `GET api/rs/role` |
| Users | `GET api/uaa/account` (`username`, `email`, `firstName`, `lastName`) |
| Issue tracker integrations | `GET api/rs/integration/project/{projectId}` (skip `disabled`) |
| Trees | `GET api/rs/tree?projectId=` |

### Writing one test case

The order matters: the case must become findable (tags) before anything else can fail.

1. **Find.** If the source maps to an existing Allure TestOps id, `GET api/rs/testcase/{id}` and check `projectId`. Otherwise find by the migration tag: `GET api/rs/testcase/__search?projectId=&rql=tag = "<prefix>:<sourceId>"&page=0&size=2` (escape quotes inside the value).
2. **Create** when not found: `POST api/rs/testcase` with `{ "projectId": 1, "name": "Login works" }`. Keep the returned id in memory for the rest of the run.
3. **Tags:** `POST api/rs/testcase/{id}/tag` with `[{ "name": "<prefix>:<sourceId>" }, { "name": "smoke" }]`. This replaces the list, so always send the migration tag.
4. **Fields:** `PATCH api/rs/testcase/{id}` with any of `name`, `description`, `precondition`, `expectedResult`, `statusId`, `testLayerId`, `links: [{ "name": "...", "url": "https://..." }]`.
5. **Custom fields:** `POST api/rs/testcase/{id}/cfv` with `[{ "name": "Checkout", "customField": { "id": 12 } }]`. This replaces all values of the case: read `GET api/rs/testcase/{id}/cfv` first and send back the values of fields the migration does not manage.
6. **Issues:** `POST api/rs/testcase/{id}/issue` with `[{ "name": "ABC-123", "integrationId": 1 }]`. Only with an enabled integration of the project.
7. **Test keys** (keys of the case in a test management system connected through an integration): `GET api/rs/testcase/{id}/testkey`, then `POST api/rs/testcase/{id}/testkey` with `[{ "name": "CALC-12", "integrationId": 2 }]`. This replaces all test keys of the case: send back the keys of other integrations.
8. **Examples** (sets of parameter values the case runs with): `POST api/rs/testcase/{id}/example` with `[[{ "name": "browser", "value": "chrome" }, { "name": "user", "value": "admin" }], ...]` replaces all examples of the case; `GET` the same path lists them, paged. The web app uses this path too. A source sets `PlannedCase.examples`; tables of Gherkin Examples go through `convert/examples.ts`, which follows the `gherkinExamples` option.
9. **Owner and members:** `POST api/rs/testcase/{id}/members` with `[{ "name": "jane", "role": { "id": -1 } }, { "name": "sam", "role": { "id": 2 } }]`. Role id `-1` is the owner. This replaces the list. An unknown user fails the whole request: on failure, retry adding members one by one to keep the valid ones and report the rest.
10. **Comments:** `GET api/rs/comment?testCaseId=` then `POST api/rs/comment` with `{ "testCaseId": 1, "body": "..." }` only for bodies not present yet.
11. **Attachments:** `GET api/rs/testcase/attachment?testCaseId=` then `POST api/rs/testcase/attachment?testCaseId=` (multipart, field `file`), only for file names not present yet. The answer is an array with the uploaded attachment. Files the migration makes from text (tables, doc strings: `sourceId` is null) are compared with `GET api/rs/testcase/attachment/{id}/content` on a rerun and replaced with `PUT` on the same path (multipart, field `file`) when they differ; the attachment id stays. Shared steps have the same calls under `api/rs/sharedstep/attachment`.
12. **Scenario:** remove the old steps (`GET api/rs/testcase/{id}/step`, then `DELETE api/rs/testcase/step/{stepId}` for each id in `root.children`), then `POST api/rs/testcase/{id}/scenario?v2=true` with `{ "steps": [...] }`.

Scenario step objects:

```json
{ "steps": [
  { "type": "body", "body": "Open the login page",
    "steps": [ { "type": "body", "body": "Nested step" }, { "type": "attachment", "attachmentId": 42 } ],
    "expectedResultSteps": [ { "type": "expected_body", "body": "The form is shown" } ] },
  { "type": "shared", "sharedStepId": 7 }
] }
```

Step bodies are plain text; `description`, `precondition`, `expectedResult` and comments are Markdown. An inline image in Markdown points at an uploaded attachment: `![name](/api/rs/testcase/attachment/{attachmentId}/content)`. Upload attachments before writing text and steps that refer to them.

### Shared steps

- Find: `GET api/rs/sharedstep?projectId=&search=<name>&archived=false`, compare names exactly. Create: `POST api/rs/sharedstep` with `{ "projectId": 1, "name": "..." }`.
- Steps: `GET api/rs/sharedstep/{id}/step`, `DELETE api/rs/sharedstep/step/{stepId}`, `POST api/rs/sharedstep/{id}/scenario` with `{ "steps": [...] }`. Attachments: `api/rs/sharedstep/attachment?sharedStepId=`.
- Give migrated shared steps a stable name that includes the source id (this tool uses `<title> [<sourceId>]`), so reruns reuse them. Migrate each shared step once per run and cache the result.

### Custom fields, layers, statuses, roles, trees

- Custom fields are instance-wide; a project uses the ones bound to it. To use a field: find it in the project, else find it globally (`api/rs/cf/suggest`), else create it (`POST api/rs/cf` with `{ "name": "Feature" }`), then bind it: `POST api/rs/cfproject/add-to-project?projectId=` with `{ "ids": [12] }`. Cache lookups and share in-flight requests so parallel cases do not create the same field twice.
- New values are created by writing them to a case. A field can be limited to a fixed list of values or to one value per case; then writing gives 400. Offer a value mapping (source value to target value or skip).
- Layers can be created: `POST api/rs/testlayer` with `{ "name": "API" }` (compare names case-insensitively).
- Statuses belong to workflows and roles are configured on the instance: do not create them, map source values to existing names and report missing ones.
- A tree that groups cases by custom fields: `POST api/rs/tree` with `{ "name": "...", "projectId": 1, "fields": [{ "id": 12 }, { "id": 13 }] }`. Keep an existing tree with the same name as is.
- Source folder or section hierarchies map well to one custom field per level (for example Epic, Feature, Story) plus a tree over those fields. Let the user choose what happens to levels deeper than the mapped ones (join into the last field, or drop).

### Reruns and idempotency

- Mark every migrated case with the tag `<prefix>:<sourceId>`, in lower case like every tag the tool writes. `normalizePlanned` (`shared/src/normalize.ts`) is applied to every planned case of every source before the dry run, the migration and the preview: it trims every value and writes tags, the layer and the status in lower case. The writer also finds cases tagged before in the source's spelling. The prefix must be required and per source (two files numbered 1, 2, 3 must not collide in one project). The prefix `testrail` matches the earlier TestRail migration tool, so its cases are updated, not duplicated.
- Find before create. After a failed step, reuse the id created earlier in the run instead of searching by tag (the tag may not be set yet).
- Replace lists that the API replaces (tags, members, scenario); merge what belongs to the user (custom field values of unmanaged fields); add only missing comments and attachments.
- Text that links to other source cases can be resolved only after those cases exist: collect such cases and rewrite them in a last pass.

### Errors and load

- 400: the request was refused because of the data (locked custom field values, unknown users, invalid issue keys). Explain per operation and point to the mapping that produced the value.
- 401: wrong, expired or revoked token. 403: the user lacks a permission for this operation in this project. 404 on a case: it was deleted meanwhile.
- 429 and 502, 503, 504: repeat with backoff, honour `Retry-After`.
- 500 `An unexpected error occurred` happens under load on any operation, including creating cases. Reads can be repeated. Writes must not be repeated blindly, the server may have applied them: find the object again (by id or tag), then update.
- Sometimes an API request is answered with status 200 and the HTML of the web application (`Content-Type: text/html`) instead of JSON. The request did not reach the API (the server or a proxy in front of it could not route it, usually under load or during a restart). It is safe to repeat. Do not report it as a data problem.
- Keep parallelism modest (this tool defaults to 2 cases at a time, each case is several sequential requests). Retry cases that failed on the server side once at the end of the run, sequentially, after a pause.

## UX that users expect from this tool

- A wizard with a done mark per step: connections (with a check button), source scope, target project, structure, field mapping, options, preview, run.
- Mappings built from live data of both systems, with examples, filled counts and value tables; unknown targets are marked "new" (will be created) or "add" (exists, will be bound to the project).
- A preview of any single case exactly as it will be written.
- A dry run before writing; a migration that can be cancelled and repeated; a phase line that says what is happening now.
- A problems list grouped by cause, with counts, affected records and a fix button; a downloadable plain text log.
- Required settings block the next step and the run with a message in red, instead of silent defaults.
- Runs remember the source, project and tag prefix they used; runs made with other settings are shown as such.

### Another Allure TestOps as the source

A profile with the source `testops` copies several projects in one run: `profile.testopsSource` holds the source connection, the project pairs (source id, target name) and the integration mapping, and `profile.testops` stays the target. The runner finds or creates each target project by name, adds the mapped integrations to it, copies its trees, then migrates the project like any other source with a profile narrowed to that pair. The transform reads `GET api/rs/testcase/{id}/overview` and the normalized scenario `GET api/rs/testcase/{id}/step`, where steps refer to children by id and an expected result is a child step the parent points to with `expectedResultId`. Files of cases and shared steps are planned as `c<id>` and `s<id>`. Workflows and statuses go through `fromtestops/workflows.ts`: `GET api/rs/workflow` lists workflows without their statuses on some versions, so statuses are read with `GET api/rs/status?workflowId=`; a missing status is created with `POST api/rs/status` (`name`, `color`), a missing workflow with `POST api/rs/workflow` (`name`, `statuses: [{ id }]`), and `PATCH api/rs/workflow/{id}` replaces the statuses of a workflow. `api/rs/workflowschema?projectId=` says which workflow manual and automated cases of a project follow. A status must belong to the workflow of the case, or Allure TestOps answers 400. A case is tagged `old_id:<source id>` by default.

Project settings are copied by `fromtestops/settings` when `testopsSource.settings.enabled` is on; `testopsSource.copyCases` turns the test cases off. `SETTINGS_SECTIONS` in `shared/src/settings.ts` is the list the server and the UI share. Rules worth keeping:

- A section plans `PlannedAction`s first and writes nothing while planning, so a dry run and a migration share the code. `SettingsCopier` runs or only logs the actions and counts them.
- Match by name, never by id: ids of two instances have nothing in common, and a wrong id silently points to something else. `test/testops-settings.e2e.test.ts` starts the ids of the source at 5000 to catch it. A filter with an id that cannot be translated is left to the user, not copied.
- What belongs to the whole instance goes through `Globals.need`, which plans the creation once and hands out the id later. Existing entries of the instance are not changed. These writes need `ROLE_ADMIN`, read from `authorities` of `GET api/uaa/account/me`; `Run.requireAdmin` refuses the run without it.
- `finish` of a section runs after the test cases: flags and default values of custom fields, shared filters.
- Defaults are removed only when the same run created the project (`ProjectCopy.fresh`).
- A failed creation is not repeated: the list is read again, and the entry counts as created when it is there.
- Versions of Allure TestOps differ in the settings they have, so a 404 for a part is reported and the rest goes on (`part`).
- Never log the address or headers of a webhook, they often hold a secret.

### File sources: CSV and XML

A file source has no connection and no scope: the profile points to a file of the library (`storage/fileStore.ts`), `isFileSource()` tells the two apart from API sources, and the wizard shows a file step instead.

The XML source is generic on purpose: there are no presets per tool. `xml/read.ts` parses the file twice with a stream parser, first to learn the structure (what repeats, what is a list, which element looks like a test case), then to flatten every case into `XmlRecord { line, values, steps, path }`. `xml/source.ts` lays those records out as a table (one row per value of a field) and reuses the CSV code for suggestions, value tables and the transform; only the step list and the section path come from the XML structure. Rules worth keeping:

- Never key behaviour on a tool name. A new export should work because of its shape. What is specific to one export goes into small dictionaries: element names for step parts (`ACTION`, `EXPECTED`, `DATA` in `read.ts`) and numeric codes with their meaning (`KNOWN_CODES` in `source.ts`), which only pre-fill the value mapping the user can change.
- Files are optional and live in `xml/files.ts`: with `profile.xml.files.download` on, addresses in fields mapped to the `attachment` target and images in text are planned as attachments and downloaded by `XmlFiles` (a `SourceAssets`). Only addresses on the configured origin are downloaded, so the credentials never leave it; everything else stays a link. An address a browser opens but an API user cannot is rewritten to the public API address of the same file by its shape (`API_ADDRESSES`).
- The detected test case element is a suggestion: `XmlFilePreview.candidates` lists the alternatives and `profile.xml.caseElement` overrides the guess.
- Add a sanitized sample of every new export to `packages/server/test/fixtures` (addresses on `example.com`) and cover it in `xml/read.test.ts` and `test/xml.e2e.test.ts`.

### Gherkin feature files

- `convert/gherkin.ts` is the only place that turns Gherkin into steps, on top of `@cucumber/gherkin`. The feature file source uses it for whole files; Xray and Zephyr use `gherkinTextSteps` for scenarios stored as text, which returns null when the text is not clean Gherkin or a part of it would be lost; then the text is split line by line.
- File names of tables and doc strings must be unique inside a case, because the writer finds attachments by name: scenario steps use `step-N`, backgrounds `background-N` and `rule-background-N`.
- `stableKeys` makes the case id from the feature, rule and scenario names, never from paths or line numbers, so moved files update their cases. Do not change the hash: existing migrations are found by it.
- `structure.levels` holds folders only. The feature and the rule go to `gherkin.featureField` and `gherkin.ruleField`, because folders nest differently and levels counted through all of them would mix folders with features. A label or `@name:value` tag mapped to the same custom field replaces the name. `mapGherkinPlace` (shared) serves the transform and the Folders step; `gherkinTreeFields` gives the tree its fields.
- Every description ends with `locationMarkdown`: the file and the place in it, like the title path the Allure adapters write. It has no option, and no line number, which would change with every edit.
- With `gherkin.outlines: "rows"`, `gherkin/outline.ts` turns an outline into one scenario per row before anything else sees it. The id of a row is made of its values (`OutlineRow.id`), not of its position. `outline.test.ts` compares the result with the pickles Cucumber runs, for all samples.
- An Allure TestOps id that several cases carry is not used for any of them (`sharedAllureId`), or they would overwrite each other.
- A file the parser refuses becomes a source case whose transform throws `CaseSkipped`, so it is counted and reported with its line. `explainParserError` words the messages of the parser for people.
- The browser packs a chosen folder into a ZIP (`FolderButton` in `FileStep.tsx`); the server only knows archives and single files.
- `dev/gherkin-samples` covers the syntax and is the fixture of `test/gherkin.e2e.test.ts`: when you add a sample, update the counts in its README and in the test.

## Testing

- Unit tests next to the code (`*.test.ts`), end-to-end tests in `packages/server/test`. Run everything with `npm test` from the root.
- `createTestOpsMock()` from `@atm/mocks` serves the subset of the Allure TestOps API listed above and keeps its state in memory (`state.testCases`, `state.customFields`, ...). Options: `latencyMs`, `rejectedCustomFieldValues` (400 for these values), `failures` (answer matching requests with 500 or with an HTML page a given number of times).
- An end-to-end test for a source should: migrate a synthetic project, check the written cases field by field, run again and expect only updates, and run once with injected failures expecting no duplicates.
- `createXrayMock()` serves Jira Cloud REST v3 and the Xray Cloud GraphQL API on one port, with a project of Manual, Cucumber and Generic tests, a called test, folders, preconditions, sets, plans, comments, links and attachments. Search pages hold two issues, so paging is always exercised.
- Test the UI against the fake servers (`npm run dev:mocks` and `npm run dev:server`): fake TestRail user `demo@example.com` with API key `demo-api-key`, fake Allure TestOps token `demo-api-token`, fake Jira and Xray on port 4003 (`demo@example.com` / `demo-jira-token`, Xray `demo-client-id` / `demo-client-secret`). Fake Qase on port 4004 with the token `demo-qase-token`. Fake ALM on port 4005: `demo` / `demo-password` or API key `demo-client` / `demo-secret`, domain DEFAULT, project Banking. Fake Zephyr and Jira on port 4006: Jira site `http://localhost:4006` (`demo@example.com` / `demo-jira-token`), Zephyr API `http://localhost:4006/v2` with the token `demo-zephyr-token`, project CALC. Fake Zephyr Squad and Jira on port 4007: Jira site `http://localhost:4007`, ZAPI `http://localhost:4007/connect` with the keys `demo-access-key` / `demo-secret-key`.
- `createQaseMock()` serves the Qase REST API v1 the migration and `dev/qase-seed.ts` use, reads and writes, with a project DEMO (suites three levels deep, classic and Gherkin cases, a shared step, nested steps, parameters, custom fields, files served from another origin than the API). Options: `pageSize` (small values exercise paging) and `rateLimit` (429 with Retry-After).
- `createAlmMock()` serves the ALM REST API in JSON, read only, with domain DEFAULT and project Banking: Test Plan folders three levels deep below Subject, tests with HTML rich text and pictures (`file://[IMAGE_BASE_PATH_PLACEHOLDER]name`), user fields with labels from the customization, design steps out of order, a step calling another test, parameters, attachments of tests and steps, a URL attachment. It follows the documented login (`alm-authenticate`, `oauth2/login` opening the session at once, `site-session`, POST `authentication-point/logout`) and rejects requests without `X-XSRF-TOKEN`. Options: `pageSize`, `sessionRequests` (the session ends after that many requests, so the client logs in again), `noCustomization` (fields only from the tests) and `legacyAuth` (only the older GET `authentication-point/authenticate` with Basic authentication).
- ALM has not been tried on a real server. The detailed log (`profile.alm.detailedLog`, on by default) is how users report problems: `AlmClient` traces every request (`traced()`, shape of answers via `recordShape`, never values except the codes in `LOGGED_VALUES`), discovery traces the project and pages of tests, `alm/diagnostics.ts` summarises each test, the connection check returns its trace in `details`. Keep secrets, cookie values and test text out of it; `alm.e2e.test.ts` checks that.
- `createZephyrMock()` serves Zephyr REST API v2 under `/v2` and the Jira REST v3 calls the source makes under `/rest`, with project CALC: nested folders, steps with HTML, test data, step custom fields and step files, calls with and without parameters, plain and BDD scripts, custom fields of every kind, issue links (one to an issue Jira does not know) and web links, files and a picture in the objective. Like Zephyr it answers 422 for steps of a case with a script and the other way round, and 404 for an empty list of files; like Jira, `id in (...)` fails as a whole when one issue is unknown. Options: `pageSize` (Zephyr lowers `maxResults`), `rateLimitOnce` (one 429 with `Retry-After` per list of test cases).
- Zephyr has not been tried on a real instance. Like ALM it has a detailed log (`profile.zephyr.detailedLog`): `ZephyrClient.traced()`, the shape of the first item of every kind via `shapeOf` (never values except the codes in `LOGGED_VALUES`), `zephyr/diagnostics.ts` summarises each test case, the connection check returns its trace in `details`. Keep tokens, emails and test text out of it; `zephyr.e2e.test.ts` checks that. The API reference is https://support.smartbear.com/zephyr-scale-cloud/api-docs/ (Zephyr Essential: https://smartbear.portal.swaggerhub.com/zephyr-squad/default/introduction). Not in the API: test case comments, history, test case parameters and test data, custom field definitions, deleting test cases.
- `createSquadMock()` serves Jira REST v3 under `/rest` and ZAPI under `/connect`, and checks every ZAPI request: the `zapiAccessKey` header, the JWT signature with the secret key, `iss`, `sub` (the account of the Jira user), `exp` and the query string hash, computed by its own code; reasons for rejections go to `state.rejected`. Steps come as a plain list for one test and as `{ testSteps, totalCount }` pages for another, one step file is only found by the attachment search.
- Zephyr Squad (ZAPI) has not been tried on a real instance and there is no seed script: new Squad sites are not available any more. Its detailed log (`profile.squad.detailedLog`) works like the Zephyr one. The JWT follows https://developer.atlassian.com/cloud/bitbucket/query-string-hash/ with the path below `/connect`; the API reference is https://zephyr-squad-cloud-v1.sb-docs.com/en/zephyr-squad-cloud-rest-api.html.
- ALM REST API: the public reference is https://admhelp.microfocus.com/alm/api_refs/REST_core/ALM_REST_API_Core.html (pages under `Content/REST_API_Core/REST/` and `/General/`); ALM 24.1 and later also has Swagger at `/qcbin/api-doc/v2/` on the server.
