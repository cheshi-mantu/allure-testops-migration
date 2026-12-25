# Allure TestOps Migration

A web tool that moves test cases into [Allure TestOps](https://qameta.io/) from **TestRail**, **Xray Cloud**, **Zephyr** (formerly Zephyr Scale), **Zephyr Essential** and the old **Zephyr Squad** on Jira Cloud, **Qase**, **OpenText ALM (Quality Center)**, **another Allure TestOps**, **Gherkin feature files**, any **CSV file** or an **XML export** of another test management tool.

Everything is configured in the browser: connect the systems, map the source structure and fields to Allure TestOps using live data from both sides, preview a converted case, do a dry run, then migrate. Running the migration again updates the migrated cases instead of duplicating them.

## Quick start

You need Docker with Compose.

```bash
mkdir ato-migration
cd ./ato-migration
curl -O https://raw.githubusercontent.com/cheshi-mantu/allure-testops-migration/main/docker-compose.yml
docker compose up -d
```

Open <http://localhost:8080>, create a profile and follow the steps.

Profiles and run logs are stored in the `migration-data` Docker volume. Use **Export to JSON** in the profile menu to move a profile to another machine and **Import** on the start page to load it. Credentials are left out of exports unless you tick *Include credentials*.

### Without Docker

You need Node.js 22.12 or later with npm, and git.

```bash
git clone https://github.com/cheshi-mantu/allure-testops-migration.git
cd allure-testops-migration
npm ci
npm run build
npm start
```

Open <http://localhost:8080>. Profiles, uploaded files and run logs are kept in the `.data` folder of the directory you start from. `npm start` runs in the foreground: stop it with Ctrl+C, start it again with the same command, and the profiles are still there.

The tool has no login, so it listens on this computer only. Settings, as environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port of the UI and the API |
| `HOST` | `127.0.0.1` | Address to listen on. `0.0.0.0` opens the tool to the network: only on a trusted one. The container image sets it, and `docker-compose.yml` publishes the port on this computer only |
| `ALLOWED_HOSTS` | | Domain names the UI is opened under, separated by commas, e.g. `migration.example.com`. `localhost`, IP addresses and names without a dot always work; `*` turns the check off |
| `DATA_DIR` | `./.data` | Folder for profiles, files and run logs |
| `LOG_LEVEL` | `info` | Server log level: `debug`, `info`, `warn` or `error` |

On Windows (PowerShell) set them before starting, for example `$env:PORT="9000"; npm start`.

To update, stop the tool, then:

```bash
git pull
npm ci
npm run build
npm start
```

## What you need

- **TestRail**: the URL, a user email and an API key (*My Settings → API Keys*). The API must be enabled in *Administration → Site Settings → API*. Read access to the project is enough.
- **Xray Cloud**: the Jira Cloud site, the email and an API token of an Atlassian account that can browse the project (*id.atlassian.com → Security → API tokens*), and an Xray API key: client id and client secret (*Jira → Apps → Xray → API Keys*).
- **Zephyr**: the Jira Cloud site, the email and an API token of an Atlassian account that can browse the project, and a Zephyr API access token (*Jira, your profile menu → Zephyr API Access Tokens*).
- **Zephyr Squad** (old experience): the Jira Cloud site, the email and an API token of an Atlassian account that can browse the project, and the Zephyr Squad API keys of the same user: access key and secret key (*Jira → Apps → Zephyr Squad → API keys*).
- **Qase**: an API token (*your profile → API tokens*) of a user who can read the project.
- **ALM**: the address of ALM and a user name and password, or an API key (client id and secret, ALM 12.60 and later), of a user who is a member of the project and can read its Test Plan.
- **CSV**: the file. Exports from spreadsheets, other test management tools and Allure TestOps itself work.
- **XML**: the file. An export with one element per test case, for example from TestRail or TestLink.
- **Gherkin**: the folder with `.feature` files, a ZIP archive of it, or one `.feature` file.
- **Allure TestOps**: the URL and an API token (*Your profile → API tokens*) of an account that can edit test cases in the target project. Listing users for owner mapping needs administrator rights; without them owners can still be typed in.

## The steps

1. **Connections.** TestRail and Allure TestOps credentials with a *Test connection* button. An optional TestRail session cookie is only needed when inline images fail to download on some TestRail versions. The TestRail API rate limit is set here too, see below.
2. **Projects.** The TestRail project, optionally some suites or a list of case ids for a trial run, and the target Allure TestOps project.
3. **Suites & sections.** The tool scans the section tree of the selected suites and shows how deep it is and which sections sit on each level. Each level gets its own Allure TestOps custom field (for example *Epic*, *Feature*, *Story*) instead of generic `Section1..N` fields. Levels deeper than the ones you map are either joined into the last mapped level (`Login / Errors`) or dropped. The suite name can go to its own field. The tool can create an Allure TestOps tree built from these fields.
4. **Fields.** Every TestRail field (system and custom) with its type, how often it is filled and example values from sampled cases. Choose a target for each: custom field, tags, layer, status, owner, links, issues, description, precondition, expected result, comment or scenario. Fields with a list of values (dropdowns, priorities, types, users, milestones, checkboxes) show all values with counts; each can be renamed, pointed at an existing Allure TestOps value or skipped. TestRail users are matched to Allure TestOps accounts by email automatically.
5. **Options.** Migration tag prefix, extra tag, link back to TestRail, text format (HTML detection), how plain text steps are split, where tables of Gherkin Examples go, attachments, shared steps, deleted cases and parallelism.
6. **Preview.** Converts one real case with the current settings and shows exactly what will be written, including custom fields, text, scenario, attachments and warnings. Nothing is written.
7. **Run.** A dry run converts every case and checks the plan against Allure TestOps: custom fields and values that will be created, unknown owners and statuses, issues without an integration. The migration shows live progress and a log with links to both systems. Runs can be stopped and repeated.

## How TestRail maps to Allure TestOps

| TestRail | Allure TestOps |
| --- | --- |
| Case title | Test case name |
| Suite | Custom field of your choice (optional) |
| Section levels 1..N | One custom field per level, joined or dropped below the last mapped level |
| Separated steps (`custom_steps_separated`) | Scenario: step, "additional info" as a nested step, expected result |
| Shared steps | Shared steps named `<title> [<TestRail id>]` |
| Text steps (`custom_steps`) | Scenario, one step per line or a single step |
| Preconditions, expected result, other text fields | Precondition, expected result or description, with optional headings |
| Dropdowns, priority, type, milestone, checkboxes | Custom fields, tags, layer or status, with value mapping |
| Created by / user fields | Owner, with user mapping |
| References | Issues (with an issue tracker integration) or links |
| Inline images and case attachments | Test case attachments; images keep their place in text |
| Tables (TestRail table syntax and HTML) | Markdown tables in text fields; CSV attachments in steps |
| Links to other TestRail cases | Links to the migrated Allure TestOps cases |

Every migrated case gets the tag `testrail:<case id>` (the prefix is configurable). Reruns find cases by this tag, so the tool can continue or refresh a migration, including one made with the previous command line migration tool when the same prefix and shared step names are used.

## Xray Cloud

Create a profile with *Xray Cloud* as the source. The steps are Connections, Projects, Folders, Fields, Options, Preview and Run.

Xray keeps the details of a test (type, steps, Cucumber or generic definition, folder, preconditions, test sets and plans) and Jira keeps the issue (summary, description, all system and custom fields, comments, links, attachments), so the tool reads both: Jira through its REST API with the account's API token, Xray through its GraphQL API with the API key. The Xray API URL is `https://xray.cloud.getxray.app` for most sites; sites with data residency use their region (`us.`, `eu.` or `au.xray.cloud.getxray.app`).

- **Projects.** The Jira project, an optional JQL filter (for example `labels = regression`) and an optional list of issue keys for a trial run. The tool finds the issue type Xray uses for tests in the project.
- **Folders.** The folders of the test repository map to one custom field per level, like TestRail sections, including the tree.
- **Fields.** Every attribute of the tests is listed with how often it is filled and example values from sampled tests, and gets a target of your choice:
  - Xray: test type, steps of Manual tests, the definition of Cucumber and Generic tests, preconditions, test sets, test plans, the full folder path;
  - Jira: description, environment, labels, priority, components, versions, assignee, reporter, status, dates, every custom field (text, select, multi-select, user, URL, number...), comments, and issue links by direction (`tests`, `is blocked by`...).
  
  Fields with a list of values show the values with counts; each can be renamed, pointed at an existing Allure TestOps value or skipped. Jira users are matched to Allure TestOps accounts by email.

| Xray and Jira | Allure TestOps (suggested, can be changed) |
| --- | --- |
| Summary | Test case name |
| Folder levels 1..N | One custom field per level, and a tree |
| Steps (action, data, expected result, step custom fields, step files) | Scenario: step, data as a nested step, expected result, attachments |
| Step calling another test | Shared step named `<key> <summary> [<issue id>]`, or the called steps copied in |
| Cucumber scenario / Generic definition | Description (Gherkin in a code block), or the scenario, one step per line |
| Preconditions | Precondition (several are listed with their keys) |
| Test type, test sets, test plans | Custom fields |
| Description, other rich text fields | Description, Markdown with images |
| Labels | Tags |
| Priority, components, versions, select fields | Custom fields, with value mapping |
| Assignee | Owner, matched by email |
| Requirements (`tests` links) | Issues of the Jira integration of the project |
| Issue key | Link back to the issue (`Jira CALC-12`) and, optionally, a test key through an integration chosen on the Options step |
| Comments | Comments |
| Issue attachments, images in text | Test case attachments; images keep their place in text |

Every migrated case gets the tag `xray:<issue key>`, in lower case like every tag: `xray:calc-12`. Xray step text and definitions are converted from Jira wiki markup; step text becomes plain text, as Allure TestOps shows step text without formatting.

## Zephyr and Zephyr Essential (Jira Cloud)

> **Not yet verified on a real Zephyr.** The Zephyr migration is built from the public Zephyr REST API reference and tested against a simulated Zephyr only. Check the connection, preview a few test cases and do a dry run before migrating. If something fails or looks wrong, keep *Detailed log* on (Connections step), then download the log of the run (Run step, *Download log*) or copy the log of the connection check, and attach it to an issue with a description of the problem.

Create a profile with *Zephyr (Scale) or Zephyr Essential, Jira Cloud* as the source. The steps are Connections, Projects, Folders, Fields, Options, Preview and Run. It is for Zephyr (formerly Zephyr Scale) and Zephyr Essential, the new Zephyr Squad built on the same platform: test cases are entities of their own with keys such as `CALC-T12`. Both answer the [Zephyr Cloud REST API v2](https://support.smartbear.com/zephyr-scale-cloud/api-docs/), which the tool only reads. The old Zephyr Squad, where tests are Jira issues of type Test and steps come from a separate API, has a source of its own, see below.

- **Connections.** The Jira site with the email and API token of an Atlassian account, the Zephyr API address and a Zephyr API access token. The address is `https://api.zephyrscale.smartbear.com/v2` by default, with `eu.`, `au.` or `de.` in front for Zephyr with data residency, and `https://prod-api.zephyr4jiracloud.com/v2` for Zephyr Essential. Zephyr does not publish its rate limits: the tool stays below *Requests per minute* (300 by default) and waits as long as Zephyr asks when it answers 429. Jira gives the keys of linked issues, the names of users (and their emails, where their privacy settings show them) and the components.
- **Projects.** The Jira project, optionally some folders (with everything inside them) or a list of test case keys for a trial run. Files of steps need one more request per step; turn off *Read files of steps* when steps have none.
- **Folders.** Test case folders map to one custom field per level, like TestRail sections, including the tree.
- **Fields.** Every attribute of the test cases is listed with how often it is filled and example values. Zephyr gives the values of custom fields but not their settings, so the kind of a custom field (list, multiple choice, checkbox, user, date, number, text) is told by the values of the sampled test cases; change the target if it is guessed wrong.

| Zephyr | Allure TestOps by default |
| --- | --- |
| Name | Test case name |
| Folder levels 1..N | One custom field per level, and a tree |
| Steps (description, test data, expected result, step custom fields, step files) | Scenario: step, data as a nested step, expected result, attachments |
| Step calling another test case | Shared step named `<key> <name>`; a call with parameter values gets the called steps copied in with the values in place of `{name}` |
| Plain text script | Scenario, one step per line |
| BDD script | Scenario, one step per line, or the description in a code block |
| Objective | Description, Markdown with pictures |
| Precondition | Precondition |
| Status | Status (Approved to Active, Draft to Draft, Deprecated to Outdated) |
| Priority, component | Custom fields, with value mapping |
| Labels | Tags |
| Owner | Owner, matched by email, or by the name when Jira hides the email |
| Covered issues | Issues of the Jira integration of the project |
| Other issue links, web links | Links |
| Custom fields | Custom fields; multi-line text in the description under its name; user fields as members with a role of your choice |
| Files of the test case and its steps | Attachments; pictures in text that are files of the test case keep their place |

Not available through the Zephyr API, so not migrated: comments and the history of test cases, and the parameters and test data table of a test case itself (values passed by a call are migrated). Every migrated case gets the tag `zephyr:<test case key>`, in lower case like every tag: `zephyr:calc-t12`.

**Detailed log.** On by default for Zephyr. Every request to Zephyr goes to the log with its status, time and the shape of the answer: how many items, the total, whether Zephyr lowered the page size, and for the first item of every kind its field names and the kind of each value (`text 23`, `html 512`, `number`, `account id`); only short codes such as ids, keys and types are written as they are. The log also holds the statuses, priorities and folders of the project, the fields offered for mapping, the run settings without credentials, and for every test case: steps or script, calls, custom fields by kind, linked issues by type, files of the test case and its steps, the shape of picture addresses in text and whether they are files of the test case, and what the test case becomes. Tokens, emails and the text of the test cases are never written; names of test cases and files are.

## Zephyr Squad, old experience (Jira Cloud)

> **Not yet verified on a real Zephyr Squad.** The Zephyr Squad migration is built from the public Zephyr Squad API reference and tested against a simulated Zephyr Squad only. Check the connection, preview a few tests and do a dry run before migrating. If something fails or looks wrong, keep *Detailed log* on (Connections step), then download the log of the run or copy the log of the connection check, and attach it to an issue with a description of the problem.

Create a profile with *Zephyr Squad, old experience (Jira Cloud)* as the source, for projects where tests are Jira issues of type Test. Jira may already call the app Zephyr Essential: if test cases have keys such as `CALC-T12`, the project has moved to the new experience and the Zephyr source above reads it. The steps are Connections, Projects, Fields, Options, Preview and Run; Zephyr Squad has no folders of tests.

Jira keeps the issue (summary, description, all system and custom fields, comments, links, attachments), the [Zephyr Squad API](https://zephyr-squad-cloud-v1.sb-docs.com/en/zephyr-squad-cloud-rest-api.html) (ZAPI, `https://prod-api.zephyr4jiracloud.com/connect`) keeps the steps. Every request to ZAPI carries the access key and a JWT signed with the secret key for the Jira user the keys belong to, so the Jira email on the Connections step must be that user's. Like Zephyr, Zephyr Squad does not publish its rate limits: the tool stays below *Requests per minute* and waits when asked to.

- **Projects.** The Jira project, the issue type of the tests (Test unless changed), an optional JQL filter and an optional list of issue keys for a trial run. When the list of steps does not name the files of a step, they are looked up step by step; turn off *Read files of steps* when steps have none.
- **Fields.** The steps and every Jira field, by name, with how often it is filled and example values, as for Xray.

| Zephyr Squad and Jira | Allure TestOps by default |
| --- | --- |
| Summary | Test case name |
| Steps (step, test data, expected result in Jira wiki markup, step files) | Scenario: step, data as a nested step, expected result, attachments |
| Description, other rich text fields | Description, Markdown with images |
| Labels | Tags |
| Priority, components, select fields | Custom fields, with value mapping |
| Assignee | Owner, matched by email, or by the name when Jira hides the email |
| Requirements (`tests` links) | Issues of the Jira integration of the project |
| Issue key | Link back to the issue (`Jira CALC-12`) and, optionally, a test key |
| Comments | Comments |
| Issue attachments, images in text | Test case attachments; images keep their place in text |

Every migrated case gets the tag `squad:<issue key>`, for example `squad:calc-12`. The detailed log works as for Zephyr: requests to ZAPI with their status, time and the shape of the answers, the shape of the first Jira issue, and per test the number and order of steps, which parts of steps are filled, step files and issue files, never keys, tokens or the text of the tests.

## Qase

Create a profile with *Qase* as the source. The steps are Connections, Projects, Suites, Fields, Options, Preview and Run. The tool reads Qase through its public REST API with an API token and never writes to it.

- **Connections.** The API token and the plan of the workspace. Qase limits API requests for the whole workspace: 150 a minute on Free, 300 on Startup, 600 on Teams and Business, 1000 on Enterprise, and at the same time a sixth of that in any 10 seconds. The tool paces all its requests to one Qase below the limit of the chosen plan and waits for as long as Qase asks when it still answers "too many requests"; the run log says how many requests were sent and how long the tool waited. A dedicated Qase has its own API and web addresses, set under *addresses for a dedicated Qase*.
- **Projects.** The Qase project, optionally some suites (with everything inside them) or a list of case ids for a trial run.
- **Suites.** Suites nested in suites map to one custom field per level, like TestRail sections, including the tree.
- **Fields.** Every attribute of the cases is listed with how often it is filled and example values from sampled cases, and gets a target of your choice:

| Qase | Allure TestOps by default |
| --- | --- |
| Description, pre-conditions | Description, precondition |
| Post-conditions | Description, under its own heading |
| Parameters | Examples of the test case: every combination of the values, while the parameters of a group change together. More than 100 combinations stay in the description as text |
| Steps (classic) | Scenario: action, data and expected result, nested steps, files of steps |
| Steps (Gherkin) | Scenario, one step per line; an Examples table stays with its line |
| Shared steps | Allure TestOps shared steps, or copied into each case |
| Severity, priority, type, behavior, automation status, milestone | Custom fields with the same names; "Not set" is skipped |
| Layer, status | Test layer, status (Actual to Active, Deprecated to Outdated) |
| Is flaky | Custom field Flaky with the value Yes |
| Tags, author | Tags, owner (matched to Allure TestOps users by email) |
| Linked issues | Issues of an issue tracker integration, or links |
| Custom fields of the project | Custom fields with the same names; URL fields as links, text fields in the description |
| Files of the case and of steps, images in text | Attachments; images keep their place in text |

Every migrated case gets the tag `qase:<project code>-<case id>`, for example `qase:demo-12`, and a link back to the case in Qase. Qase text is Markdown and is kept as it is.

## ALM (Quality Center)

> **Not yet verified on a real ALM server.** The ALM migration is built from the public ALM REST API reference and tested against a simulated ALM only. Check the connection, preview a few tests and do a dry run before migrating. If something fails or looks wrong, keep *Detailed log* on (Connections step), then download the log of the run (Run step, *Download log*) or copy the log of the connection check, and attach it to an issue with a description of the problem.

Create a profile with *OpenText ALM (Quality Center)* as the source. The steps are Connections, Projects, Folders, Fields, Options, Preview and Run. The tool reads the Test Plan of a project through the ALM REST API (`/qcbin/rest`) and never writes to it. The REST API of ALM 12 and later answers in JSON, which the tool needs. The API is described in the public [ALM REST API Reference (Core)](https://admhelp.microfocus.com/alm/api_refs/REST_core/ALM_REST_API_Core.html); ALM 24.1 and later also serves a Swagger reference at `/qcbin/api-doc/v2/` on the server itself.

- **Connections.** The address of ALM, with or without `/qcbin`, and either a user name and password or an API key (client id and secret, created in Site Administration). The tool logs in with the resources the ALM REST API reference documents (`alm-authenticate`, or `oauth2/login` for an API key, then `site-session`), falling back to the older Basic authentication resource on older versions. It opens one session per check, discovery, preview or run, logs in again when ALM ends a long session, and logs out as soon as it is done.
- **Projects.** The domain and project, optionally some Test Plan folders (with everything inside them) or a list of test ids for a trial run.
- **Folders.** Test Plan folders below *Subject* map to one custom field per level, like TestRail sections, including the tree.
- **Fields.** The fields of the test entity, by the labels the project gave them in its customization (user fields such as `user-01` show as *Priority* or whatever the project calls them). Inactive and internal fields are left out. Each field gets a target of your choice:

| ALM | Allure TestOps by default |
| --- | --- |
| Description | Description; pictures in it become attachments and keep their place |
| Comments | A comment of the case |
| Design steps | Scenario: description and expected result of every step in step order, files of the steps, pictures in step text; a step name someone changed from "Step N" stays with its step |
| Steps that call another test | Allure TestOps shared steps named after the called test, or its steps copied into the case |
| Parameters | The description, as a list of names with default values; or one example of the test case with the default values |
| Designer | Owner, matched to Allure TestOps users by email or user name |
| Status | Status (Ready to Active; Design, Imported and Repair to Draft) |
| Type | Custom field Test type (MANUAL to Manual, QUICKTEST_TEST to UFT…) |
| User fields with a list of values | Custom fields with the same labels; values of multi-value lists each become a value |
| User fields with users | Members with a role of your choice, e.g. Reviewer |
| Other user fields | Custom fields; memo fields in the description under their label |
| Attachments of the test | Attachments of the case; URL attachments become links |

**Detailed log.** On by default for ALM. Every request to ALM goes to the log with its status, time and the shape of the answer: how many entities and `TotalResults`, and for the first entity of every kind of collection its field names and the kind of each value (`text 23`, `html 512`, `number`); only short codes such as the test type, status, `ref-type` or `link-test` are written as they are. The log also holds the field settings of the project, how the login went (which resources answered, which cookies were set, by name only), the run settings without credentials, and for every test: the number and order of design steps, called tests, parameters, attachments of the test and its steps, pictures in text and whether ALM lists them, and what the test becomes. Passwords, secrets, cookie values and the text of the tests are never written; names of tests and files are. In the run log these lines are at the debug level, shown under *With details*.

Every migrated case gets the tag `alm:<test id>`, for example `alm:1024`. ALM tests have no web address, so there is no link back. Parameters such as `<<<amount>>>` stay in the step text as they are.

## Another Allure TestOps

Create a profile with *Another Allure TestOps* as the source to copy projects of one Allure TestOps instance into another, one to one. The steps are Connections, Projects, Options, Preview and Run; there is no field mapping, because every field keeps its name.

- **Connections.** The URL and an API token of both instances. The source is only read.
- **Projects.** Choose any number of projects of the source. Each goes into a project of the target with the same name, which you can change: the project is created on the first run and found by its name on the next ones. Manual and automated test cases are both migrated by default; either can be left out, by the Automated flag of the case. A list of case ids limits a trial run.
- **Integrations.** Issues and test keys belong to an integration (Jira, YouTrack…). For every integration the chosen projects use, choose the integration of the target they go through; one with the same name and type is suggested, and the migration adds it to the target project. Credentials of integrations cannot be copied: if the target has no such integration, an administrator sets it up there first (Administration, Integrations), then reload the list.

Every test case is copied, manual and automated: name, description, precondition and expected result, the automated flag, the scenario with nested steps, expected results and files, shared steps with their files, tags, links, the test layer, the workflow and status, the owner and members with their roles, every custom field with all its values, issues and test keys, examples and comments. The trees of the project are copied with their custom fields, and so is the workflow that manual and automated cases of the project follow. Custom fields, their values and layers missing in the target are created. Workflows are found by name: a workflow the target lacks is created with the statuses of the source (by name and colour), and a status missing in a workflow of the same name is added to it. The status of a case is always taken from its own workflow. Roles are matched by name and must exist in the target; the dry run and the run log say what would be created and what is missing.

Every copied case gets the tag `old_id:<id of the case in the source>`, for example `old_id:12344`; reruns find the cases by this tag and update them. Test plans, launches and their results, defects and links between test cases are not copied.

### Project settings

Turn on **Project settings** under *What to copy* on the Options step to copy the settings of the projects as well. Every group can be left out, and so can the test cases, if you need the settings only.

| Group | What is copied |
| --- | --- |
| Project settings | Description, automatic closing of launches, live documentation, project properties, labels, release statuses and workflows, cleanup rules, what an upload updates in test cases |
| Custom fields | The fields of the project with their values, required, locked and default value, the mapping of result labels to fields |
| Trees | Trees of test cases |
| Workflows | The workflows of manual and automated test cases, with their statuses |
| Environments, Test layers, Roles | The mapping of keys in results to environment variables, test layers and roles |
| Error categories | Categories and the rules that find them, shared and of the project |
| Integrations | Project settings of integrations, the mapping of issues and test keys, export. Integrations are the ones chosen on the Projects step |
| Webhooks | Created turned off, so that the new project sends no events until you turn them on |
| Dashboards | Dashboards with their widgets |
| Access | Public or private project, groups and users with their permission sets |
| Shared filters | Filters of test cases, launches and results shared with the project, and the base filter |

**The API token of the target must belong to an administrator (`ROLE_ADMIN`).** Custom fields and their shared values, environment variables, test layers, roles, statuses, workflows, shared error categories and rules, permission sets and groups belong to the whole target instance. The tool finds them by name and creates the ones the target lacks, for the whole instance. It checks the token on the Connections step and before every run: without the role neither a dry run nor a migration with settings starts. Entries of the instance that exist are used as they are and not changed, except that a workflow gets the statuses it lacks. The source needs a user who can see the settings of its projects.

Start with a dry run: it writes nothing, and the log lists every entry that would be created, separately for the instance and for the project. The run page has a table with the counts for each group.

- **Existing projects.** Settings that differ are changed to match the source, missing ones are created, nothing is removed. Dashboards, webhooks and error rules with a name of the source are left as they are.
- **New projects.** Allure TestOps creates a project with defaults: trees, dashboards, custom fields and others. The run that creates the project removes the ones the source does not have. If that run was stopped halfway, a later one treats the project as existing and keeps them; delete the project in the target first if you want a clean copy.
- **Order.** Required and locked flags, default values of custom fields and shared filters are written after the test cases, because a default value would change cases without a value and filters need the tags and values the cases bring. The flags are set for the project only.
- **By hand.** The Problems list on the run page names what the tool cannot do: credentials of integrations, members of created groups, users the target does not have, filters and widgets with conditions that name users, issues or other entries by id. CI jobs and private filters of users are not copied.
- **Versions.** A setting only one of the two Allure TestOps versions has is skipped and listed.
- **Reruns.** A setting that is already the same is left as it is. A failed one is tried again.

## Values as they are written

Every value the migration writes is trimmed: spaces at the start and the end are removed, and values that are empty after that are left out. This covers names, text, custom field values, tags, links, issues, members, examples and steps.

The test layer and the status are written in lower case, `e2e` and `draft`. Allure TestOps layers and statuses are matched without regard to case, so an existing layer `E2E` or status `Draft` is used as it is; a layer the migration creates is created in lower case.

Every tag the migration writes is in lower case too: the migration tag, the additional tag and the tags that come from source fields (`Smoke` and `smoke` become one tag `smoke`). A case migrated earlier with a tag as the source spells it, for example `xray:CALC-12`, is still found on a rerun, and its tags are rewritten in lower case.

## Gherkin Examples

The table under `Examples:` of a Scenario Outline is read as a whole in every source: Gherkin feature files, Gherkin cases of Qase, Cucumber tests of Xray, BDD scenarios of TestRail, and any text of a CSV or XML file mapped to the scenario. The Options step says where it goes: a Markdown file `examples.md` attached to the step that says Examples (the default, except for feature files), or examples of the test case, one per row with the column titles as parameter names, and then the Examples step is left out of the scenario. For feature files every row can also become a test case of its own. Reruns replace the examples of the case.

A data table or a doc string (`"""` or ```` ``` ````) below a step becomes a file of that step in feature files, in Cucumber tests of Xray and in BDD scripts of Zephyr. A script that is not valid Gherkin is read line by line, one step per line.

## Gherkin feature files

Create a profile with *Gherkin feature files* as the source. The steps are Connection (Allure TestOps only), Feature files, Project, Folders, Fields, Options, Preview and Run.

On the Feature files step choose a folder: the browser packs the `.feature` files of the folder and all its subfolders into one archive and uploads it, other files stay on your computer. A ZIP archive or one `.feature` file can be uploaded too. The files are read with the official Gherkin parser, so every keyword and language of Gherkin works.

### Folders, files, features and rules

On the Folders step you choose custom fields of Allure TestOps for the place of a scenario:

- every level of folders has its own row, empty until you choose a field;
- the name of the feature goes to *Feature* and the name of the rule goes to *Story*. Both fields can be changed or cleared.

The tool can create a tree from these fields: folders, then the feature, then the rule. Folders that all files share, such as `src/test/resources`, are left out.

For example, a scenario under a rule in `web/shop/checkout/discounts.feature`:

| Part | Value | Custom field |
| --- | --- | --- |
| Folder level 1 | web | You choose, for example *Epic* |
| Folder level 2 | shop | You choose, for example *Component* |
| Folder level 3 | checkout | You choose, for example *Section* |
| Feature | Discounts | *Feature* |
| Rule | A coupon gives its discount once per order | *Story* |

- **Folders of different depth.** The feature is always in its own field: for `api/health.feature`, which has one folder, and for the example above, which has three.
- **Names in tags.** When a tag with a value goes to the same custom field, its value is used instead of the name. A scenario with `@allure.label.feature:Checkout` or `@FEATURE:Checkout` gets the feature *Checkout*, and `@allure.label.story:` replaces the name of the rule.
- **File name.** It is used only when the feature has no name. The full path of the file is always written in the description, see *Location* below. The field *File* on the Fields step can put it in another place too, for example a custom field.
- **Deeper folders.** Levels without their own row can be joined into the last mapped field or left out.

### Parts of a feature file

| In the file | In Allure TestOps by default | Where to change |
| --- | --- | --- |
| Name of a `Scenario` or `Example` | Name of the test case | Always so |
| `Scenario Outline` with `Examples` | One test case; `<parameters>` stay in its name and steps, and every row of all `Examples` tables becomes an example (a set of parameter values) of the case | Options: a Markdown file with the table, or a separate test case for every row, see *Scenario Outline* below |
| `Given`, `When`, `Then`, `And`, `But` | Scenario: steps with their keywords; the bullet `*` is left out | Fields, *Steps* |
| `Background` of a feature or a rule | First steps of every scenario | Options: a shared step, or the precondition |
| Data table | A CSV file attached to its step | Always so, except for a background in the precondition |
| Doc string | A file attached to its step: `step-3.json`, `.xml`, `.md`, `.yaml` and so on, by the type after the quotes (`"""json`). Without a type, JSON and XML are recognised by their content, the rest is `.txt` | Always so, except for a background in the precondition |
| Descriptions of the scenario, `Examples`, rule and feature | Description, the last three under their own headings | Fields |
| Location: path of the file, names of the feature, the rule and the scenario | The last part of the description, under the heading *Location* | Always so |
| Tags of the feature, rule, scenario and `Examples` | Tags | Fields |
| `@allure.label.owner:<name>`, `@OWNER=<name>` | Owner | Fields |
| `@allure.label.layer:<name>` | Test layer | Fields |
| `@allure.label.severity:<name>`, `@SEVERITY=<name>`, `@critical` and other severities | Custom field *Severity* | Fields |
| `@allure.label.epic:<name>`, `@EPIC:<name>`, and the same for feature and story | Custom fields *Epic*, *Feature* and *Story* | Fields |
| Other `@allure.label.<name>:<value>` | A custom field with the name of the label. Labels that describe a run, such as package, testClass and testMethod, are not migrated | Fields |
| `@allure.link`, `@LINK=` | Links. Values that are not addresses are skipped with a warning | Fields |
| `@allure.issue`, `@ISSUE=`, `@issue:` | Links when all values are addresses, otherwise issues of an integration you choose | Fields |
| `@allure.tms`, `@TMSLINK=` | Links when all values are addresses, otherwise tags | Fields |
| `@allure.id:<id>` (Cucumber-JVM, Cucumber.js), `@allure.label.allure_id:<id>` (Behave), `@allure_id:<id>` (Cucumber.rb) | The test case with this id is updated. An id set in the code of the tests is not in the feature file, so the tool does not see it. An id that several test cases share, for example from a tag above the feature, is not used. Choose *Do not migrate* for *Allure TestOps id* when the ids belong to another Allure TestOps or project | Fields |
| Other `@name:value` and `@name=value` | Tags | Fields: any other target, for example the case id |
| Comments (`#`) | Not migrated | |

The name and the value of a tag can be separated by `:` or `=`. The Allure tags of this table are recognised in upper and lower case: `@EPIC:Web` and `@epic=Web` mean the same.

*Location* looks like this. The path starts with the folder you chose (or is the path in the ZIP archive), and includes the folders that all files share. When a file moves, the next run updates it.

```markdown
### Location

- File: `features/web/shop/checkout/discounts.feature`
- Feature: `Discounts`
- Rule: `A coupon gives its discount once per order`
- Scenario: `Apply a coupon`
```

### Scenario Outline: one test case or many

By default a `Scenario Outline` is one test case, and every row of its `Examples` is a set of parameters of this case. Choose *A separate test case for every row* on the Options step to get a test case per row instead:

- The values of the row replace `<parameters>` in the name, the steps, the data tables, the doc strings and the description.
- When the names of the rows come out equal, the other parameters are added: `Log in [user: jane, role: admin]`.
- A test case gets the tags, the name and the description of its own `Examples` table only.
- An outline without rows stays one test case.
- Test cases are found on a rerun by the values of the row. New, moved and sorted rows do not touch the other test cases. A row with a changed value becomes a new test case, and the old one stays.
- An `@allure.id` above the outline applies to all its rows. One test case of Allure TestOps cannot be all of them, so the id is not used, and the tool says so.

Choose before the first migration. When you change this option later, the test cases created before stay in the project, and you delete them yourself.

### Good to know

- **Folders to skip.** `node_modules` and `target` are skipped by default because builds put copies of feature files there; change the list on the Feature files step. Hidden folders are always skipped.
- **Files with errors.** A file the parser refuses is listed with its line and the reason on the Feature files step and in the results of a run; the other files are migrated. The tool also warns about steps that Gherkin silently reads as description text, for example below `Scenario` without a colon.
- **Trial run.** *Only these scenarios* accepts names of scenarios, files or folders, for example `web/auth`.
- **Reruns.** Cases are tagged `gherkin:<id>`, where the id is made of the feature, rule and scenario names. Choose the folder again after the files changed and run the migration: moved files and changed steps, tables and doc strings update the same cases. A renamed scenario becomes a new case, and the old case stays; to rename freely, map a tag with a stable id, such as `@TestCaseKey=CALC-T12`, to *Case id*. Scenarios whose feature, rule and scenario names all repeat are told apart by their file and order.
- **Several sets of files in one project.** Give each profile its own tag prefix on the Options step.

`dev/gherkin-samples` holds feature files that cover the whole syntax, to try the import on.

## CSV files

Create a profile with *CSV file* as the source. The steps are Connection (Allure TestOps only), CSV file, Project, Sections, Columns, Options, Preview and Run.

- **File library.** Uploaded files are kept in the data volume. Any profile can pick a file that is already there, and a file used by a profile cannot be deleted. The file itself is not part of a profile export; after importing a profile on another machine, upload the file again.
- **Reading.** Delimiter (`,` `;` tab `|`) and encoding (UTF-8, UTF-16, Windows-1252 and others) are detected automatically and can be set by hand. Quoted cells may contain delimiters and line breaks. The first rows are shown exactly as the tool reads them.
- **Rows and cases.** A case is one row, or several: rows without a name (or with the same id as the row before) continue the previous case, the usual layout of exports with one step per row. The tool detects this.
- **Columns.** Every column gets a target suggested from its header and content: name, case id, description, precondition, expected result, scenario, expected results of steps, custom field, tags, layer, status, owner, member with a role, links, issues, comment, or an Allure TestOps id to update existing cases. Columns with a short list of values show all values with counts, and each value can be renamed, pointed at an existing Allure TestOps value or skipped. Multi-value cells are split by a separator.
- **Sections.** A column with a path such as `Web > Checkout > Payment` or `/Web/Checkout/Payment` is detected; its levels are mapped to custom fields exactly like TestRail sections, including the tree.
- **Steps.** The scenario cell may use one step per line, numbered steps, indentation for sub-steps (tabs or spaces), the Allure TestOps export syntax (`[step 1]`, `[expected.step 1.1]`), a custom regular expression, or be a single step; the format is detected. Expected results come from a marker inside the steps (for example `Expected:`) or from a separate column, matched to the steps by position.
- **Reruns.** Cases are tagged `csv:<case id>` (or a hash of the name when the file has no id column), so running again updates the same cases.

CSV files carry text only: attachments and shared steps are not part of this source.

## XML files

Create a profile with *XML file* as the source. The steps are Connection (Allure TestOps only), XML file, Project, Sections, Fields, Options, Preview and Run.

There is one XML source for every tool. The file is read by its structure, not by the name of the tool that made it, so exports of TestRail (*Test Cases → Export → XML*), TestLink and other test management tools work the same way:

- **Test cases.** The element that repeats and has a title or name is a test case; `case`, `testcase`, `test` and similar names are preferred. The XML file step shows the detected element, the number of cases and the first cases as they are read. When the guess is wrong, choose another element from the list.
- **Fields.** Child elements and attributes of a case become fields, named by their path inside the case, for example `custom/preconds` or `@name`. A value wrapped with its id (`<priority><id>3</id><value>High</value></priority>`) reads as the value. A list of values (`<platforms><item>…</item><item>…</item></platforms>`) is one field with several values. A list of name and value pairs, the usual form of custom fields, gives one field per name. A list of records, such as attachments, gives a field per child (`attachments/name`, `attachments/url`).
- **Steps.** A list of step elements inside a case becomes the scenario. The parts of a step are recognised by their names: action (`content`, `actions`, `step`…), expected result (`expected`, `expectedresults`…) and data (`additional_info`, `data`…). Steps without an expected result are kept. Steps written as text in one field, including BDD scenarios, can be mapped to the scenario too, with the same step formats as in CSV files. A case takes its scenario from the first of these fields that is filled.
- **Sections.** The named elements around a case (suites, sections, folders, at any depth) are its section path. Its levels are mapped to custom fields on the Sections step exactly like TestRail sections, including the tree.
- **Mapping.** Every field gets a suggested target from its name and content, the same way as CSV columns, and fields with a short list of values show all values with counts for renaming or skipping. Technical values (internal ids, order numbers) are set to *Do not migrate*. Numeric codes of known exports are translated as a first suggestion, for example TestLink importance `3` to `High`.
- **Reruns.** Cases are tagged `<prefix>:<case id>` with the id as it is written in the file, for example `xml-regression:c1697`, or a hash of the name when the file has no id.

- **Attached files.** An XML file holds the addresses of attached files and of images inside text, not the files. By default a field with such addresses (suggested target *Attachments*) gives links named after the files, and images in text become links. To attach the files themselves, turn on *Download attached files* on the Connection step and enter the address of the source system with a user and password or API key, or a request header. Files listed in fields mapped to *Attachments* are then downloaded and attached to the cases, and images keep their place in text and steps. *Test download* reads the first file the XML refers to and says what is wrong when it cannot. Files are downloaded only from the address you enter and the credentials are sent only to it; addresses on other hosts stay links. A file that cannot be downloaded does not stop the migration: the case is migrated, the run lists the problem, and running again adds the file.

Shared steps are not part of this source.

## TestRail API rate limit

TestRail Cloud allows 180 API requests per minute per instance on Professional and 300 on Enterprise; TestRail Server has no limit ([TestRail docs](https://support.testrail.com/hc/en-us/articles/7077083596436-Introduction-to-the-TestRail-API)). The tool paces its requests to stay within the limit chosen on the Connections step: Professional (default), Enterprise, a custom number, or off for TestRail Server. The limit covers everything the tool sends to that TestRail instance at once (discovery, previews and runs of all profiles). Because the limit is shared with every other API user of the instance, such as CI jobs posting results, a custom value below the plan limit leaves them room. If TestRail still answers 429, the tool waits for the time given in `Retry-After` before sending anything else.

A migration needs roughly one TestRail request per case, plus one per attachment and shared step; case lists are read 250 at a time. The dry run estimates the number of requests and the minimum duration, and every run reports how many requests it sent and how long it waited for the limit.

## Security

- The UI has no login. `docker-compose.yml` publishes it on `127.0.0.1` only; do not expose it on a shared network without a protecting proxy.
- Behind a proxy with a domain name, set `ALLOWED_HOSTS` to that name, or the tool answers **This address is not allowed**. The check keeps other web sites from reading the tool through your browser. Requests from other web sites that would change something are refused too.
- Credentials are sent only to the host they were entered for. A file on another host, or a redirect to one, is read without them.
- Credentials are stored in the data volume in files readable only by the container user. The API never sends them back to the browser.
- TLS verification can be turned off per connection for self-signed certificates; it is on by default.

## Development

Requirements: Node.js 22.12+.

```bash
npm install
npm run build        # shared, server, web, mocks
npm test             # unit tests and an end-to-end migration against fake servers
```

Run locally with fake TestRail and Allure TestOps servers:

```bash
npm run dev:mocks    # TestRail on :4001, Allure TestOps on :4002, Jira and Xray Cloud on :4003, Qase on :4004, ALM on :4005, Zephyr and Jira on :4006, Zephyr Squad and Jira on :4007
npm run dev:server   # API and UI on :8080 (UI from packages/web/dist)
npm run dev:web      # optional: UI with hot reload on :5173, proxies /api to :8080
```

Or everything in containers, built from the sources:

```bash
docker compose -f dev-compose.yml up --build -d
docker compose -f dev-compose.yml run --rm --build tests -d
```

Fake server credentials: TestRail user `demo@example.com` with API key `demo-api-key`, Allure TestOps token `demo-api-token`. Inside `dev-compose.yml` use `http://mocks:4001` and `http://mocks:4002` as URLs; from the host use `http://localhost:4001` and `http://localhost:4002`. The fake Jira and Xray Cloud run on port 4003 (`http://mocks:4003` or `http://localhost:4003` for both the Jira site and the Xray API URL): Jira `demo@example.com` with token `demo-jira-token`, Xray client id `demo-client-id` and secret `demo-client-secret`. The fake Qase runs on port 4004 with the API token `demo-qase-token`: enter `http://mocks:4004` or `http://localhost:4004` as the Qase API address. The fake ALM runs on port 4005 (`http://mocks:4005` or `http://localhost:4005`): user `demo` with password `demo-password`, or API key `demo-client` with secret `demo-secret`, domain DEFAULT and project Banking. The fake Zephyr and Jira run on port 4006: Jira site `http://mocks:4006` or `http://localhost:4006` with `demo@example.com` and token `demo-jira-token`, Zephyr API address `http://localhost:4006/v2` (or `http://mocks:4006/v2`) with the token `demo-zephyr-token`, project CALC. The fake Zephyr Squad and Jira run on port 4007: Jira site `http://localhost:4007` with `demo@example.com` and token `demo-jira-token`, Zephyr Squad API address `http://localhost:4007/connect` with the access key `demo-access-key` and the secret key `demo-secret-key`, project CALC.

### Test data in a real Xray Cloud

`dev/xray-seed.ts` fills a Jira Cloud project with Xray tests that cover what the migration reads: Manual tests with formatted steps, step files and called tests, Cucumber and Generic tests, preconditions (also more than ten on one test), folders, test sets and plans, labels, priorities, components, versions, descriptions with images and tables, comments, attachments and requirement links. It also creates about 30 realistic scenarios of a web shop, its API and mobile app (`dev/xray-seed-scenarios.ts`), and `--bulk N` adds N variations of them (browsers, locales, roles, negative input) for paging and speed. Manual tests vary in shape: steps as written, steps only, steps without expected results, one check at the end, and long tests of 15 to 25 steps with or without expected results; the label `shape-...` tells which. Everything it creates is labelled `atm-seed`, and `--cleanup --yes` deletes it again. The project needs the Xray issue types and Story.

```bash
export JIRA_URL=https://yourcompany.atlassian.net JIRA_EMAIL=you@example.com JIRA_API_TOKEN=...
export XRAY_CLIENT_ID=... XRAY_CLIENT_SECRET=...   # XRAY_URL for regional sites
npx tsx dev/xray-seed.ts --project KEY --bulk 300
npx tsx dev/xray-seed.ts --project KEY --cleanup --yes
```

### Test data in a real Zephyr

`dev/zephyr-seed.ts` fills a Jira Cloud project with Zephyr test cases through the Zephyr API: nested folders, steps with formatted text, tables, test data, step custom fields and step files, calls to other test cases with and without parameters (also a call inside a call), BDD scripts with a Scenario Outline, plain text scripts, statuses (it adds *In review*), priorities, components, owners, estimates, labels, covered Jira stories, web links, files, an empty test case, a long name and non-Latin text, plus the scenarios of `dev/xray-seed-scenarios.ts` and `--bulk N` variations of them. Custom fields cannot be created through the API: create the ones listed at the top of the script in Zephyr first to get them filled. Pictures in text cannot be put there through the API either: paste one into an objective and a step by hand. Everything it creates is labelled `atm-seed`. The Zephyr API cannot delete test cases: `--cleanup` lists them and deletes the seeded Jira stories; delete the test cases in Zephyr by the label.

```bash
export JIRA_URL=https://yourcompany.atlassian.net JIRA_EMAIL=you@example.com JIRA_API_TOKEN=...
export ZEPHYR_API_TOKEN=...   # ZEPHYR_URL for regions and Zephyr Essential
npx tsx dev/zephyr-seed.ts --project KEY --bulk 300
npx tsx dev/zephyr-seed.ts --project KEY --cleanup --yes
```

### Test data in a real Qase

`dev/qase-seed.ts` fills a Qase project with the same scenarios: suites three levels deep, custom fields of every type (their titles start with "ATM"), milestones, shared steps, attachments, and cases with classic steps (data, expected results, nested steps, files, shared steps), Gherkin cases, cases without steps, parameters, tags and every system field. It is paced for the rate limit of the Free plan. Running it again adds only what is missing. `--dry` shows what would be created, `--create` creates the project when it does not exist. `--cleanup --yes` removes the seeded suites, cases, shared steps and milestones; custom fields belong to the whole workspace, so they are deleted only with `--fields`.

```bash
export QASE_API_TOKEN=...   # QASE_URL for a dedicated Qase
npx tsx dev/qase-seed.ts --project CODE --bulk 300
npx tsx dev/qase-seed.ts --project CODE --cleanup --yes
```

### Test data in a real TestRail

`dev/testrail-seed.ts` fills one TestRail project with the same scenarios, for trying both the API migration and the migration of an XML export: several suites, nested sections with descriptions, milestones, shared steps, custom fields of every type (bound to that project only), cases on the Steps, Text, Exploratory and BDD templates, Markdown and HTML text, tables, inline images, attachments, references and estimates. It needs a TestRail administrator. `--dry` prints what would be created without touching TestRail; An existing project with that name is reused, also one that allows a single suite only: the suites then become top sections. `--cleanup --yes` deletes only the suites and top sections the script made, with their cases, and keeps the project, its other content and the fields, because TestRail has no API to delete custom fields (remove the "ATM ..." fields in Administration, Customizations).

```bash
export TESTRAIL_URL=https://yourcompany.testrail.io TESTRAIL_EMAIL=you@example.com TESTRAIL_API_KEY=...
npx tsx dev/testrail-seed.ts --dry --bulk 300
npx tsx dev/testrail-seed.ts --bulk 300
```

### Layout

```
packages/
  shared/   profile schema (zod), API types, default mappings, section level mapping
  server/   Fastify API, TestRail, Jira, Xray, Zephyr, Zephyr Squad, Qase, ALM and Allure TestOps clients, CSV, XML and Gherkin reading, conversion, migration engine
  web/      React + Mantine UI
  mocks/    fake TestRail, Jira with Xray Cloud, Zephyr with Jira, Zephyr Squad with Jira, Qase, ALM and Allure TestOps servers with synthetic projects
```

The conversion is split into a pure transformation (`server/src/convert`), which turns a TestRail case into a planned Allure TestOps case and backs both the preview and the migration, and a writer (`server/src/engine/writer.ts`) that applies the plan idempotently.

## License

[Apache License 2.0](LICENSE)
