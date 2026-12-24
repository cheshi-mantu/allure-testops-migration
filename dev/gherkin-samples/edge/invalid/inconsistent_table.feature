Feature: Inconsistent table

  Scenario: Rows with different numbers of cells
    Given the table:
      | a | b |
      | 1 | 2 | 3 |
      | 4 |
