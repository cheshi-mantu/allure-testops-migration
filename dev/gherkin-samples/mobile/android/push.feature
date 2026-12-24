Ability: Push notifications

  Scenario: A push notification opens the order
    Given my order was shipped
    When I tap the push notification
    Then the order page opens
