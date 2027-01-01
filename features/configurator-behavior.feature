Feature: Operate the configurator in a terminal
  The user can understand the choices, review them and recover from errors.

  Scenario: Stop from the configurator
    Given the built configurator is available
    When I press Ctrl+C in the terminal
    Then the configurator exits and restores the terminal

  Scenario: See hidden feature rows
    Given the built configurator is available
    When I scroll and resize the feature list
    Then hidden rows above and below are announced without blank rows

  Scenario: Understand rating suggestions
    Given the built configurator is available
    When I focus the danger rating
    Then the screen describes its suggestions

  Scenario: Return from review
    Given the built configurator is available
    When I open review and return to the feature list
    Then my position and choices remain

  Scenario: Confirm before discarding choices
    Given the built configurator is available
    When I change a choice and press Escape
    Then the configurator warns before discarding it

  Scenario: Follow installation progress
    Given the built configurator is available
    When I create a project from review
    Then the screen identifies the running installation

  Scenario: Understand a failed project check
    Given the built configurator is available
    When the generated project check fails
    Then the failure screen identifies the failed stage and lets me exit
