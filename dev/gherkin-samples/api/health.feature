Feature: Health check

  Scenario: The service answers
    When I send GET "/health"
    Then the response status is 200
