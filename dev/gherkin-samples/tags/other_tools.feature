# Tags that other test management tools and frameworks write into feature files to link a
# scenario with a test case, a requirement or a run setting.
@REQ_CALC-1
Feature: Tags of other tools

  # Zephyr: the test case key.
  @TestCaseKey=CALC-T12
  Scenario: Zephyr test case
    Given a step

  # Xray: the test and the requirement it covers.
  @TEST_CALC-21 @REQ_CALC-2
  Scenario: Xray test
    Given a step

  # TestRail: the case id.
  @C1234
  Scenario: TestRail case
    Given a step

  # Qase: the case id, title and fields.
  @QaseId=17 @QaseFields={"severity":"major","priority":"high"}
  Scenario: Qase case
    Given a step

  # Azure DevOps through SpecSync, and work items.
  @tc:4321 @wi:987
  Scenario: Azure DevOps test case
    Given a step

  # Serenity BDD.
  @issue:ABC-1 @issues:ABC-2,ABC-3 @manual @manual-result:passed
  Scenario: Serenity manual test
    Given a step

  # Run settings that are not metadata.
  @wip @skip @ignore @slow @fixture.browser.firefox @browser=chrome @retry(3)
  Scenario: Run settings
    Given a step
