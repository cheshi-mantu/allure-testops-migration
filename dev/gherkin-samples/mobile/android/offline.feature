@mobile @android
Business Need: Offline catalog
  "Business Need" and "Ability" are English aliases of "Feature".

  Scenario: Browse the catalog offline
    Given I opened the catalog once
    And the phone is offline
    When I open the catalog
    Then I see the products from the last visit
