Feature: Log in
  The same feature name as in web/auth/login.feature, and a scenario with the same name.

  Scenario: Log in with a valid password
    Given I use the mobile app
    When I log in as "jane@example.com" with the password "Secret#1"
    Then I see the dashboard
