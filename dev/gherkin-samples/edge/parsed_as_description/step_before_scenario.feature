Feature: A step outside of a scenario
  Gherkin reads the "Given" line below as a line of this description, not as a step:
  the file is valid, but the step belongs to no scenario.

  Given a step that belongs to no scenario

  Scenario: A valid scenario after it
    Given a step
