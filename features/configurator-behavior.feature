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

  Scenario: Navigate repeatedly without losing the display
    Given the built configurator is available
    When I move repeatedly between the settings and feature list
    Then the screen keeps its rows and exactly one cursor

  Scenario: Paste into the middle of a project name
    Given the built configurator is available
    When I paste text at the name cursor and continue typing
    Then the name keeps the pasted and typed text at that position

  Scenario: Read a colored tool error
    Given the built configurator is available
    When the package manager reports a colored error
    Then the failure screen shows the message without terminal codes

  Scenario: Keep the display intact with a long name
    Given the built configurator is available
    When I enter a long project name
    Then the settings, feature rows, and borders remain visible

  Scenario: Paste a name containing terminal codes
    Given the built configurator is available
    When I paste a name containing terminal control codes
    Then the name displays without terminal codes

  Scenario: Read a failure after resizing
    Given the built configurator is available
    When I scroll a long failure and resize the terminal
    Then scrolling and the error lines remain correct

  Scenario: Read wide tool output on the failure screen
    Given the built configurator is available
    When the package manager reports wide characters and tabs
    Then the failure screen keeps the output and recovery steps visible

  Scenario: Keep the display intact beside a long directory notice
    Given the built configurator is available
    When I open a non-empty target from a long folder path
    Then the notice, settings, feature rows, and cursor remain visible

  Scenario: Read details beside a capped directory notice
    Given the built configurator is available
    When I select a strictness level from a non-empty target with a very long path
    Then the notice, settings, details, feature rows, and cursor remain usable

  Scenario: Review a wide folder path
    Given the built configurator is available
    When I open review for a folder whose path contains wide characters
    Then the complete folder path is visible in review
