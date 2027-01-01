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

  Scenario Outline: Suggest checks from one rating
    Given an empty workspace for a new project
    When I create "rated-project" non-interactively with "<rating>" set to "<value>"
    Then the generated project includes "<included>"
    And the generated project does not include "<not included>"
    And the command explains each suggestion by naming "<rating>" and its value

    Examples:
      | rating     | value  | included                                           | not included                         |
      | danger     | 2      | none                                               | strict-types, mutation-testing       |
      | danger     | medium | strict-types, strict-lint, typed-errors            | mutation-testing, independent review |
      | danger     | 8      | strict-types, mutation-testing, independent review | property-testing                     |
      | complexity | 5      | property-testing                                   | state-machine-testing                |
      | complexity | high   | property-testing, state-machine-testing            | mutation-testing                     |
      | vagueness  | 5      | example scenarios                                  | human checkpoint                     |
      | vagueness  | 9      | example scenarios, human checkpoint                | mutation-testing                     |
      | exposure   | 5      | gitleaks, dependency-audit                         | hostile-input tests                  |
      | exposure   | high   | gitleaks, dependency-audit, hostile-input tests    | mutation-testing                     |

  Scenario: Keep ratings separate
    Given an empty workspace for a new project
    When I create "separate-ratings" non-interactively with danger 2 and vagueness 9
    Then the project manifest records danger 2 and vagueness 9 as separate ratings
    And the project manifest records which rating suggested each check
    And neither the command output nor the project contains a combined score

  Scenario: Decline a suggested check without prompts
    Given an empty workspace for a new project
    When I create "declined-check" non-interactively with danger 8 and without "mutation-testing"
    Then the generated project does not include "mutation-testing"
    And the project manifest records "mutation-testing" as a declined suggestion

  Scenario: Configure optional ratings with flags
    Given an empty workspace for a new project
    When I create "interactive-ratings" with complexity 5 and no other ratings
    Then the generated manifest records complexity 5
    And property-based testing is selected from that rating

  Scenario: Create without ratings
    Given an empty workspace for a new project
    When I create "unrated-project" with explicit core features and no ratings
    Then the project manifest contains no ratings

  Scenario Outline: Reject an invalid rating before writing files
    Given an empty workspace for a new project
    When I create "invalid-rating" non-interactively with "<rating>" set to "<value>"
    Then the command fails and names "<rating>" and its allowed values
    And no project files are written

    Examples:
      | rating    | value   |
      | danger    | 11      |
      | danger    | -1      |
      | vagueness | unknown |

  Scenario: Combine a preset with ratings
    Given an empty workspace for a new project
    When I create "mixed-project" non-interactively with the Minimum preset and danger 8
    Then the generated project includes the Minimum features
    And danger adds strict-types, strict-lint, typed-errors, mutation-testing, and independent review
    And installing dependencies and running the project checks succeeds

  Scenario: Leave the Minimum preset unchanged
    Given an empty workspace for a new project
    When I create "minimum-project" non-interactively with the Minimum preset
    Then the generated project has the same features and checks as before ratings were added
