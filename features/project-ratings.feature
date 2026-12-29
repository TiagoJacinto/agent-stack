Feature: Choose quality checks from project ratings
  Developers can add stricter quality checks one by one, or rate their project and get suggested checks.
  Each check must fail when the mistake it exists to catch is present.

  Scenario Outline: A selected check passes on the new project and catches its mistake
    Given an empty workspace for a new project
    When I create "<project>" non-interactively with the "<feature>" feature
    Then installing dependencies and running "<command>" succeeds
    When I introduce this mistake: "<mistake>"
    Then running "<command>" fails and names the mistake's file

    Examples:
      | project        | feature               | command   | mistake                                                 |
      | strict-types   | strict-types          | typecheck | two different kinds of ID are swapped in a call         |
      | strict-lint    | strict-lint           | lint      | a promise is neither awaited nor handled                |
      | typed-errors   | typed-errors          | typecheck | one declared failure is not handled                     |
      | property-tests | property-testing      | test      | a rule breaks only for an input no example test covers  |
      | state-machine  | state-machine-testing | test      | a transition the model forbids is allowed               |
      | mutation-tests | mutation-testing      | mutation  | the assertions are removed from the starter tests       |

  Scenario: Run mutation testing in GitHub Actions
    Given an empty workspace for a new project
    When I create "mutation-ci" non-interactively with the "mutation-testing,github-actions" features
    Then the GitHub Actions workflow runs the "mutation" script
    And the "mutation" script fails when the mutation score is below 60

  Scenario: Leave the Minimum preset unchanged
    Given an empty workspace for a new project
    When I create "minimum-project" non-interactively with the Minimum preset
    Then the generated project has the same features and checks as before ratings were added
