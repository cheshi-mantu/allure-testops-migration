@web @auth
Feature: Log in
  As a registered customer
  I want to log in with my email and password
  So that I can see my orders.

  The login page is the entry point for every **signed-in** feature.
  See https://example.com/wiki/login for the design.

  Background:
    Given the shop is open
    And a customer "jane@example.com" with the password "Secret#1" exists

  @smoke @critical
  Scenario: Log in with a valid password
    Given I am on the login page
    When I log in as "jane@example.com" with the password "Secret#1"
    Then I see the dashboard
    And the header shows "Jane Doe"
    But I do not see the admin menu

  Scenario: Log in with a wrong password
  The account is not locked after one wrong attempt.
    Given I am on the login page
    When I log in as "jane@example.com" with the password "wrong"
    Then I see the message "Wrong email or password"
    And I am still on the login page

  Example: Log out
    Given I am logged in as "jane@example.com"
    When I click "Log out"
    Then I am on the login page

  Scenario: Shopping list with star steps
    Given I am logged in as "jane@example.com"
    * I have eggs in the cart
    * I have milk in the cart
    When I open the cart
    Then I see 2 products
