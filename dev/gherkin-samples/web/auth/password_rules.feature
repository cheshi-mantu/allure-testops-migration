@web @auth @validation
Feature: Password rules
  A new password is checked against the rules below while the customer types it.

  @regression
  Scenario Outline: Password "<password>" gives "<message>"
  Each rule is checked on its own; the first broken rule is shown.
    Given I am on the sign-up page
    When I enter the password "<password>"
    Then I see "<message>"
    And the "Create account" button is <state>

    @positive
    Examples: Strong passwords
      | password    | message         | state   |
      | Valid#Pass1 | Strong password | enabled |
      | Ä€ß#long1x  | Strong password | enabled |

    @negative
    Examples: Weak passwords
    Passwords that break exactly one rule.
      | password      | message                     | state    |
      | short         | At least 8 characters       | disabled |
      | nouppercase1! | At least one capital letter | disabled |
      | NoDigits!!    | At least one digit          | disabled |
      |               | Enter a password            | disabled |

  Scenario Template: Reset link expires after <hours> hours
    Given I asked for a password reset link
    When <hours> hours pass
    Then the link <works>

    Scenarios:
      | hours | works          |
      | 1     | still works    |
      | 24    | no longer works |
