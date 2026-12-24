@api @orders
Feature: Orders API
  Doc strings as step arguments: request and response bodies with content types,
  both delimiters, escaped delimiters and indentation that must be kept.

  Background:
    Given I have an API token

  Scenario: Create an order
    When I send POST "/api/v2/orders" with:
      """json
      {
        "items": [
          {"sku": "MUG-1", "qty": 2}
        ]
      }
      """
    Then the response status is 201
    And the response body matches:
      ```json
      {"id": "${json-unit.any-string}", "status": "created"}
      ```

  Scenario: Doc strings of other content types
    When I send POST "/api/v2/import" with:
      """xml
      <orders>
        <order id="1">
          <item sku="MUG-1" qty="2"/>
        </order>
      </orders>
      """
    Then the log contains:
      """
      first line (no indent)
        second line (two more spaces)

      fourth line after an empty one
      """
    And the help page shows:
      """markdown
      # Orders

      * **Create**: POST /api/v2/orders
      * **Read**: GET /api/v2/orders/{id}
      """

  Scenario: Delimiters inside doc strings
    Then the template is:
      """
      a line with three backticks
      ```
      and an escaped delimiter
      \"\"\"
      """
    And the other template is:
      ```
      a line with three quotes
      """
      and an escaped delimiter
      \`\`\`
      ```
    And an empty doc string is accepted:
      """
      """

  Scenario: A step with both a data table and a doc string
    When I send a batch:
      | id | method |
      | 1  | GET    |
      | 2  | DELETE |
      """
      X-Request-Id: 42
      """
    Then the batch answers 2 results
