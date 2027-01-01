import type { IncludePreset, OptionalFeatureId, StrictnessLevel } from "./catalog.js";
import type { RatingName } from "./ratings.js";

export const featureBlurbs: Readonly<Record<OptionalFeatureId, string>> = {
  oxfmt: "Formats the project's source files.",
  oxlint: "Lints the project's source files.",
  "anti-slop": "Adds lint rules that catch vague or unsafe code.",
  "anti-slop-effect": "Adds Effect-specific anti-slop rules.",
  "strict-lint": "Catches mistakes such as a promise nobody waits for.",
  eslint: "Lints with ESLint as well as, or instead of, Oxlint.",
  ultracite: "Applies Ultracite's shared lint rules.",
  "strict-types": "Catches missing returns, fallthrough cases, and swapped IDs.",
  "typed-errors": "Catches a declared failure that a matchError call leaves out.",
  vitest: "Runs the project's unit tests.",
  "property-testing": "Checks rules against inputs no example covers.",
  "state-machine-testing": "Checks transitions the model forbids.",
  "mutation-testing": "Checks that tests fail when the code is wrong.",
  "agent-context": "Adds README, AGENTS, glossary, and progress files for coding agents.",
  "github-actions": "Runs the project's checks on GitHub.",
  gitleaks: "Fails the build when a secret is committed.",
  "dependency-audit": "Fails the build when a dependency has a known high advisory.",
  "vite-react": "Adds a Vite + React app.",
  "react-compiler-babel": "Compiles React with the Babel compiler.",
  "react-compiler-oxc": "Compiles React with the experimental Oxc compiler.",
  "control-plane-template": "Adds a local control-plane app.",
  "control-plane-overview": "A page that lists the selected control-plane routes.",
  "control-plane-health": "A page that shows whether the app is running and ready.",
  "control-plane-configuration": "A page that shows and edits local configuration.",
  "control-plane-operations": "A page that runs local control-plane operations.",
  "control-plane-diagnostics": "A page that shows redacted diagnostics.",
  "control-plane-self-test": "A page that runs the reference self-test.",
  tailwind: "Adds Tailwind CSS.",
  "radix-ui": "Adds Radix UI primitives.",
  "shadcn-ui": "Adds shadcn/ui helpers on top of Radix UI.",
  playwright: "Runs browser tests with Playwright.",
  "testing-library": "Renders React components in unit tests.",
  "axe-checks": "Checks rendered pages for obvious accessibility problems.",
};

export const strictnessCopy: Readonly<
  Record<StrictnessLevel | "none", { readonly title: string; readonly lines: readonly string[] }>
> = {
  none: {
    title: "None",
    lines: [
      "How tightly agents are checked. Pick one.",
      "",
      "None adds no extra checks. You can still pick features yourself.",
    ],
  },
  minimum: {
    title: "Minimum",
    lines: [
      "How tightly agents are checked. Pick one.",
      "",
      "Minimum adds formatting, linting, Anti-slop, Ultracite, unit tests, agent context, GitHub Actions, secret scanning, and dependency auditing.",
    ],
  },
  low: {
    title: "Low",
    lines: [
      "How tightly agents are checked. Pick one.",
      "",
      "Low adds strict types to Minimum: it catches missing returns, fallthrough cases, and swapped IDs.",
    ],
  },
  medium: {
    title: "Medium",
    lines: [
      "How tightly agents are checked. Pick one.",
      "",
      "Medium adds strict linting to Low: it catches mistakes such as a promise nobody waits for.",
      "",
      "Recommended for production projects.",
    ],
  },
  high: {
    title: "High",
    lines: [
      "How tightly agents are checked. Pick one.",
      "",
      "High adds typed errors, property-based testing, and mutation testing to Medium.",
    ],
  },
  maximum: {
    title: "Maximum",
    lines: [
      "How tightly agents are checked. Pick one.",
      "",
      "Maximum adds state-machine testing to High.",
    ],
  },
};

export const includeCopy: Readonly<
  Record<IncludePreset, { readonly title: string; readonly lines: readonly string[] }>
> = {
  "web-app": {
    title: "Web app",
    lines: ["What the project contains. Pick any.", "", "Web app adds Vite + React."],
  },
  "control-plane": {
    title: "Control plane",
    lines: [
      "What the project contains. Pick any.",
      "",
      "Control plane adds the control-plane app, its six pages, and Vite + React.",
    ],
  },
  "ui-kit": {
    title: "UI kit",
    lines: [
      "What the project contains. Pick any.",
      "",
      "UI kit adds shadcn/ui, Radix UI, Tailwind, and Vite + React.",
    ],
  },
  "browser-tests": {
    title: "Browser tests",
    lines: [
      "What the project contains. Pick any.",
      "",
      "Browser tests add Playwright, Testing Library, and axe accessibility checks.",
    ],
  },
};

export const ratingCopy: Readonly<Record<RatingName, string>> = {
  danger:
    "Danger: how bad a subtle mistake is. From medium it suggests strict types, strict linting, and typed errors. High adds mutation testing and independent review.",
  complexity:
    "Complexity: how difficult the work is once its scope is clear. From medium it suggests property-based testing. High adds state-machine testing.",
  vagueness:
    "Vagueness: how much is still undecided. From medium it suggests example scenarios. High adds a human checkpoint.",
  exposure:
    "Exposure: who can send the project input. From medium it suggests secret scanning and dependency auditing. High adds hostile-input tests.",
};
