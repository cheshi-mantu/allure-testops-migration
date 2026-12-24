Feature: Unclosed doc string

  Scenario: The doc string never ends
    Given a body:
      """
      {"a": 1}

  Scenario: This line is read as part of the doc string
    Given a step
