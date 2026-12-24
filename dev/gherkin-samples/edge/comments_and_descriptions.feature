# A comment before the feature.
Feature: Descriptions and comments
  A description of several lines.
  # A comment inside the description is not part of it.
  It may contain *Markdown*, <b>HTML</b>, a URL https://example.com
  and lines that look like keywords: Given, When, Then.

  It may have empty lines in the middle.

  Scenario: Description with comments and empty lines
  This description
  # comment

  has an empty line and a comment in the middle.
    # A comment between steps.
    Given a step
    # Another comment.
    When another step   # this is not a comment: it is part of the step text
    Then a third step

Scenario: Without indentation
This description is not indented.
Given a step that is not indented
 Then a step indented with one space

  Scenario Outline: Outline with a description
  The description of an outline may use <param>.
    Given the <param>

    Examples: Examples with a description
    Examples can have a description too.
    # and a comment
      | param |
      | value |
