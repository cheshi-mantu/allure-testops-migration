Feature: Keywords with and without colons
  Gherkin reads "Scenario" without a colon as a line of this description, and a colon after a
  step keyword as the start of the step text.

  Scenario A scenario without a colon
    Given a step that also goes to the description

  Scenario: Steps with a colon after the keyword
    Given: a step
    When: something happens
