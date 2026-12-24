Feature: Long names and long steps

  Scenario: A very long scenario name that goes on and on to check how a name of more than two hundred and fifty five characters is handled when it becomes the name of a test case in Allure TestOps, which may limit the length of names, so the end of this name may be cut off somewhere around here or later end
    Given a step with a very long text that goes on and on to check how a long step text is kept in the scenario: Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.
    Then it is kept as is
