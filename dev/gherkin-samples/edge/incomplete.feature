Feature: Incomplete parts
  Parts that are valid Gherkin but give no runnable scenario, or empty names.

  Background: A background with a name and a description
  It runs before every scenario of the feature.
    * a step of the background

  Scenario: No steps

  Scenario:
    Given a scenario without a name

  Scenario Outline: Steps, no examples
    Given the <what>

  Scenario Outline: No steps, no examples

  Scenario Outline: Examples without a table
    Given the <what>

    Examples:

  Scenario Outline: Only the header row
    Given the <what>

    Examples:
      | what |

  Scenario Outline: A parameter that is not a column
    Given the <what> and the <missing>

    Examples:
      | what  | unused |
      | thing | extra  |

  Scenario Outline: Same name twice
    Given the <what>

    Examples:
      | what |
      | a    |
      | a    |

  Scenario: Same name twice
    Given the scenario name is not unique in this file
