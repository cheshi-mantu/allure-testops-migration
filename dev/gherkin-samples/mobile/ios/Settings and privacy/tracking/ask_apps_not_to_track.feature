@mobile @ios
Feature: Ask apps not to track
  A deep folder path with spaces in folder names.

  Scenario: Turn tracking requests off
    Given I open Settings
    When I open "Privacy & Security" > "Tracking"
    And I turn off "Allow Apps to Request to Track"
    Then apps cannot ask to track me
