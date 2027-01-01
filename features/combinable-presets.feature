Feature: Combinable strictness and Include presets
  People choose how strict a project is and what it contains together.

  Scenario: Create a project with an Include preset
    Given an empty workspace for a new project
    When I create "web-project" non-interactively with the preset "web-app"
    Then the generated project includes vite-react
    And the generated manifest records the presets "web-app"
    And installing dependencies and running the project checks succeeds

  Scenario: Combine a strictness level with an Include preset
    Given an empty workspace for a new project
    When I create "combined-project" non-interactively with the preset "medium,control-plane"
    Then the generated project includes Medium and the control plane
    And the generated manifest records the presets "medium,control-plane"
    And the generated shipping gates follow Medium
    And installing dependencies and running the project checks succeeds

  Scenario: Remove one page from a combined preset
    Given an empty workspace for a new project
    When I create "without-health" non-interactively with the preset "medium,control-plane" without "control-plane-health"
    Then the generated project includes the control plane without Health
    And the generated manifest records the presets "medium,control-plane"
    And the generated manifest records "control-plane-health" as omitted
    And installing dependencies and running the project checks succeeds

  Scenario: Refuse two strictness levels before writing
    Given an empty workspace for a new project
    When I try to create "two-levels" non-interactively with the preset "low,high"
    Then the command fails before writing a project
    And the error names both strictness levels

  Scenario: Refuse an unknown preset before writing
    Given an empty workspace for a new project
    When I try to create "unknown-preset" non-interactively with the preset "medium,nonsense"
    Then the command fails before writing a project
    And the error names the unknown preset

  Scenario: Keep combined presets when the screen opens with flags
    Given an empty workspace for a new project
    When I open the interactive configurator with "--preset medium,control-plane --without control-plane-health --danger 8"
    Then the screen shows Medium and Control plane
    And Enter opens a review that keeps Control plane without Health

  Scenario: Keep individual choices while changing Include presets
    Given an empty workspace for a new project
    When I open Medium and Control plane with ESLint, a danger rating, and Health removed
    And I add UI kit on the configurator and open Review
    Then Review keeps ESLint, the rating suggestions, and Control plane without Health
