@web @shop
Feature: Cart
  Data tables as step arguments: products, prices and cells with escaped characters.

  Scenario: Cart totals are computed from the products
    Given the catalog has the products:
      | sku   | name          | price | in stock |
      | MUG-1 | Mug           | 12.50 | yes      |
      | PEN-2 | Pen           | 1.20  | yes      |
      | TEE-3 | T-shirt "XL"  | 25.00 | no       |
    When I add to the cart:
      | sku   | qty |
      | MUG-1 | 2   |
      | PEN-2 | 10  |
    Then the cart total is 37.00
    And the cart shows:
      | name | qty | sum   |
      | Mug  | 2   | 25.00 |
      | Pen  | 10  | 12.00 |

  Scenario: Table cells with escaped characters
    Given products with these names:
      | name                     | note                        |
      | Pipe \| Cable            | a pipe inside a cell        |
      | Back\\slash              | one backslash               |
      | Two\nlines               | a new line inside a cell    |
      | Ünïcödé ½ ✓ 😀           | non-ASCII text              |
      |                          | an empty cell               |
    Then each product is shown with its name as is

  Scenario: A table without a header row
    Given the coupons are
      | TEN  |
      | HALF |
      | FREE |
    When I apply "HALF"
    Then the discount is 50%

  Scenario: One-row table as a key-value list
    Given the delivery address is:
      | street | Main Street 1 |
      | city   | Berlin        |
      | zip    | 10115         |
    Then the delivery costs 4.99
