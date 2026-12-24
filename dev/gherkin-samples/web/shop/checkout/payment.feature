@web @shop @checkout @payment
Feature: Payment
  Parameters of a scenario outline can be used in the scenario name, in the description,
  in step text, inside data tables and inside doc strings.

  @3ds
  Scenario Outline: Pay <amount> with a <card> card
  Paying <amount> with the test card <number>.
    Given my cart total is <amount>
    When I pay with the card:
      | number   | holder   | expires |
      | <number> | <holder> | 12/30   |
    And the bank answers:
      """json
      {"status": "<status>", "amount": "<amount>", "card": "<card>"}
      """
    Then the order is <result>
    And <result> <result> is written twice to the log

    Examples: Cards of the payment provider test mode
      | card       | number           | holder   | status   | amount | result   |
      | Visa       | 4242424242424242 | Jane Doe | approved | 10.00  | paid     |
      | Mastercard | 5555555555554444 | John Roe | declined | 99.99  | not paid |
      | 3-D Secure | 4000002500003155 | Jane Doe | 3ds      | 0.01   | waiting  |

  Scenario Outline: Values with special characters
    Given the field "<field>" has the value "<value>"
    Then the value is shown as "<value>"

    Examples:
      | field   | value             |
      | price   | $100.00           |
      | path    | C:\\Temp\\        |
      | pipe    | a \| b            |
      | angle   | <not a parameter> |
      | quote   | "quoted"          |
      | spaces  |   padded          |
