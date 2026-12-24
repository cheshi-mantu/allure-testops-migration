# Gherkin samples

Feature files that cover the Gherkin syntax as the [Gherkin reference](https://cucumber.io/docs/gherkin/reference/), the [tags reference](https://cucumber.io/docs/cucumber/api/#tags) and the grammar of the [official parser](https://github.com/cucumber/gherkin) describe it, plus the tags that the Allure adapters for Cucumber-JVM, Cucumber.js and Behave and other tools write into feature files. The folders and subfolders are part of the sample: they are the structure a migration has to keep.

All files except those in `edge/invalid` are valid for `@cucumber/gherkin` 42: 79 scenarios and scenario outlines in 34 files; `edge/invalid` has 7 files with parse errors.

## Folders

| Path | What it covers |
| --- | --- |
| `web/auth/login.feature` | Feature tags, a description of several paragraphs with Markdown and a URL, `Background`, `Scenario` and its alias `Example`, a scenario description, `Given`/`When`/`Then`/`And`/`But` and `*` steps |
| `web/auth/password_rules.feature` | `Scenario Outline` with parameters in the name and steps, two named and tagged `Examples` with a description, an empty cell, the aliases `Scenario Template` and `Scenarios` |
| `web/shop/checkout/cart.feature` | Data tables: with a header, without one, key-value rows, escaped `\|`, `\\` and `\n`, non-ASCII text, empty cells |
| `web/shop/checkout/discounts.feature` | `Rule` with its own `Background`, tags and description, scenarios before the first rule, an outline inside a rule with tagged `Examples`, a rule without a name |
| `web/shop/checkout/payment.feature` | Outline parameters in the scenario name, the description, a data table and a doc string; one parameter used twice in a step; values with `$`, `\`, `\|`, `<...>`, quotes and spaces |
| `api/v2/orders.feature` | Doc strings: content types `json`, `xml`, `markdown`, `"""` and ```` ``` ```` delimiters, escaped delimiters, kept indentation, an empty doc string, a data table and a doc string on one step |
| `api/health.feature` | The smallest useful file |
| `mobile/ios/Settings and privacy/tracking/` | A deep path with spaces in folder names |
| `mobile/android/` | The aliases `Business Need` and `Ability` of `Feature` |
| `tags/allure_tags.feature` | Allure tags: `@allure.id:`, `@allure.label.<name>:` and `=` (owner, severity, epic, feature, story, suites, layer, package, any label), bare severities such as `@blocker`, links `@allure.issue.<name>:<url>`, `@allure.tms...`, `@allure.link...`, the older `@ISSUE=`, `@TMSLINK=`, `@LINK=`, `@LINK.<type>=`, `@SEVERITY=`, `@OWNER=`, `@FLAKY`, `@KNOWN`, `@MUTED`, tags on `Examples` |
| `tags/other_tools.feature` | Tags of other tools: Zephyr `@TestCaseKey=`, Xray `@TEST_` and `@REQ_`, TestRail `@C1234`, Qase `@QaseId=`, Azure DevOps `@tc:`, Serenity `@issue:` and `@manual`, run settings such as `@wip` and `@skip` |
| `tags/tag_syntax.feature` | Tags on several lines, a comment after a tag, `#` inside a tag, joined tags, duplicates, tags that differ in case, non-ASCII tags, inheritance from the feature, rule, outline and examples |
| `i18n/` | `# language:` headers: Greek, German, French (keywords with an apostrophe), Spanish, Japanese (keywords without a space after them), emoji, a header with extra spaces; non-ASCII file names |
| `edge/` | Comments and descriptions everywhere, incomplete parts (no steps, no examples, examples without a table or with only a header, a parameter that is not a column, nameless scenarios, a duplicated scenario name), a background only, a feature without scenarios, an empty file, a file of comments only, the same feature and scenario name as another file, very long lines, CRLF line endings with a byte order mark and tabs, a Latin-1 file, an upper-case `.FEATURE` extension, a `.txt` file to skip |
| `edge/parsed_as_description/` | Valid files whose mistakes Gherkin silently reads as description text: a step before any scenario, `Scenario` without a colon |
| `edge/invalid/` | Parse errors the migration has to report with the file and line: a step table with different cell counts, an unclosed doc string, two features in one file, a tag above `Background`, a background after a scenario, text before the feature, an unknown language |
