@web @shop @checkout
Feature: Discounts
  Rules group the scenarios of one business rule. Each rule may have its own background,
  tags and description; tags of the feature are inherited by every rule and scenario.

  Background:
    Given I am logged in as "jane@example.com"

  Scenario: No discount without a coupon
    Given my cart total is 100.00
    When I open the checkout
    Then I pay 100.00

  Rule: A coupon gives its discount once per order
  Only one coupon can be applied to an order.

    Background:
      Given my cart total is 100.00

    @smoke
    Example: Apply a coupon
      When I apply the coupon "TEN"
      Then I pay 90.00

    Example: The second coupon replaces the first
      When I apply the coupon "TEN"
      And I apply the coupon "HALF"
      Then I pay 50.00
      And I see "Only one coupon per order"

  @loyalty
  Rule: Loyal customers get 5% on top

    Background:
      Given I bought something in the last 30 days

    Scenario Outline: Loyalty discount with the coupon <coupon>
      Given my cart total is <total>
      When I apply the coupon "<coupon>"
      Then I pay <price>

      Examples:
        | total  | coupon | price |
        | 100.00 | TEN    | 85.50 |
        | 200.00 | HALF   | 95.00 |

      @edge
      Examples: Without a coupon
        | total  | coupon | price |
        | 100.00 |        | 95.00 |

  Rule:

    Scenario: Scenario of a rule without a name
      Given my cart total is 0.00
      Then the checkout button is disabled
