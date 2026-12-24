# Tags that the Allure adapters for Cucumber-JVM, Cucumber.js and Behave read as test metadata.
# Values cannot contain spaces. Both ":" and "=" separate the name and the value.
@allure.label.epic:WebInterface
@allure.label.feature:EssentialFeatures
@allure.label.parentSuite:WebInterface @allure.label.suite:EssentialFeatures
Feature: Labels
  Every scenario here carries Allure metadata in its tags.

  @allure.id:1001
  @allure.label.owner:jane
  @allure.label.severity:critical
  @allure.label.story:CreateLabels
  @allure.label.subSuite:Labels
  @allure.label.layer:web
  @allure.label.jira:AE-2
  @NewUI @Essentials
  Scenario: Create a label
    Given I am on the labels page
    When I create the label "bug"
    Then I see the label "bug" in the list

  # Cucumber-JVM and Behave: a bare severity name is the severity.
  @blocker
  @allure.label.owner=john
  @allure.label.story=EditLabels
  @allure.label.allure_id:1002
  Scenario: Rename a label
    Given the label "bug" exists
    When I rename it to "defect"
    Then I see the label "defect" in the list

  # Links. Behave: @allure.<type>[.<name>]:<url>. Cucumber-JVM: @ISSUE=, @TMSLINK=, @LINK=, @LINK.<type>=.
  @allure.issue.UI-123:https://issues.example.com/UI-123
  @allure.tms.TMS-456:https://tms.example.com/TMS-456
  @allure.link.Design:https://design.example.com/labels
  @ISSUE=UI-124 @TMSLINK=TMS-457 @LINK=https://example.com/docs @LINK.mockup=labels-v2
  Scenario: Delete a label
    Given the label "defect" exists
    When I delete it
    Then the label list is empty

  # Cucumber-JVM older style: upper-case composite tags.
  @SEVERITY=minor @OWNER=sam
  @FLAKY @KNOWN @MUTED
  Scenario: Sort labels
    Given the labels "b", "a", "c" exist
    When I sort the labels by name
    Then I see "a", "b", "c"

  @allure.label.package:org.example @allure.label.testClass:TestLabels @allure.label.testMethod:TestSearch()
  @allure.label.page:/{org}/{repo}/labels
  Scenario Outline: Search labels by "<query>"
    Given the labels "bug", "feature", "docs" exist
    When I search for "<query>"
    Then I see <count> label(s)

    @allure.label.severity:normal
    Examples:
      | query | count |
      | b     | 1     |
      | e     | 2     |
