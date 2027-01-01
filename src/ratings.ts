import {
  COMPLEXITY_SCALE,
  DANGER_SCALE,
  DEFINEDNESS_LADDER,
  levelOf,
  RATING_WORDS,
  toRating,
} from "@tiagojacinto/risk-rating";

import { featureCatalog, type OptionalFeatureId } from "./catalog.js";

export const ratingNames = ["danger", "complexity", "vagueness", "exposure"] as const;
export type RatingName = (typeof ratingNames)[number];
export type Ratings = Readonly<Partial<Record<RatingName, number>>>;

/** Suggestions that are advice to an agent, written into AGENTS.md. Nothing enforces them. */
export const instructions = {
  "independent review":
    "before merging a change that could cause serious harm, have someone (or an agent with fresh context) who did not write it review it against the requirements.",
  "example scenarios":
    "before writing code, write concrete examples of the expected behaviour (input, action, result) and get them confirmed.",
  "human checkpoint":
    "before building, stop and ask a person to confirm the goal and the chosen approach, and ask again when either changes.",
  "hostile-input tests":
    "when you add or change a place that takes outside input, test it with malformed, oversized and malicious values, and check that they are rejected.",
} as const;

export type InstructionId = keyof typeof instructions;
export type SuggestionId = OptionalFeatureId | InstructionId;

export interface Suggestion {
  readonly id: SuggestionId;
  readonly rating: RatingName;
  readonly value: number;
}

export interface RecordedSuggestion extends Suggestion {
  readonly accepted: boolean;
}

export interface RatingRecord {
  readonly ratings: Ratings;
  readonly suggestions: readonly RecordedSuggestion[];
}

interface RatingDefinition {
  readonly question: string;
  readonly anchors: readonly (readonly [string, string])[];
}

const wordAnchors = (scale: Readonly<Record<string, string>>): RatingDefinition["anchors"] =>
  Object.entries(scale);

export const ratingDefinitions: Readonly<Record<RatingName, RatingDefinition>> = {
  danger: {
    question: "Danger: how bad is a subtle mistake?",
    anchors: wordAnchors(DANGER_SCALE),
  },
  complexity: {
    question: "Complexity: how difficult is the work once its scope is clear?",
    anchors: wordAnchors(COMPLEXITY_SCALE),
  },
  vagueness: {
    question: "Vagueness: how much is still undecided?",
    // Vagueness is the opposite of definedness: 10 minus the ladder's level.
    anchors: [10, 8, 5, 3, 1].flatMap((level) =>
      DEFINEDNESS_LADDER.filter((step) => step.level === level).map(
        (step) => [String(10 - level), step.describes] as const,
      ),
    ),
  },
  exposure: {
    question: "Exposure: who can send it input?",
    anchors: wordAnchors({
      none: "Runs only on your machine, with input you wrote",
      low: "A few trusted people use it, with no outside input",
      medium: "Signed-in users, or input from other systems",
      high: "Anyone on the internet can send it input",
      max: "A public target that handles money, credentials or personal data",
    }),
  },
};

export const acceptedValues = `${Object.keys(RATING_WORDS).join(", ")} or 0 to 10`;

/** What each rating suggests from medium, and what high adds. */
export const policy: Readonly<
  Record<RatingName, Readonly<Record<"medium" | "high", readonly SuggestionId[]>>>
> = {
  danger: {
    medium: ["strict-types", "strict-lint", "typed-errors"],
    high: ["mutation-testing", "independent review"],
  },
  complexity: { medium: ["property-testing"], high: ["state-machine-testing"] },
  vagueness: { medium: ["example scenarios"], high: ["human checkpoint"] },
  exposure: { medium: ["gitleaks", "dependency-audit"], high: ["hostile-input tests"] },
};

export function isInstruction(id: string): id is InstructionId {
  return Object.hasOwn(instructions, id);
}

/** `field` is how the error names the rating, such as `--danger`. */
export function parseRating(input: string, field: string): number {
  return toRating(field, input);
}

export function suggestions(ratings: Ratings): readonly Suggestion[] {
  return ratingNames.flatMap((rating) => {
    const value = ratings[rating];
    if (value === undefined) return [];
    const level = levelOf(value);
    const { medium, high } = policy[rating];
    const ids = level === "high" ? [...medium, ...high] : level === "medium" ? medium : [];
    return ids.map((id) => ({ id, rating, value }));
  });
}

const hyphenated = (name: string): string => name.trim().replace(/[\s-]+/g, "-");

export function parseDeclined(value: string): readonly SuggestionId[] {
  const declined = value.split(",").map((name) => {
    const id = suggestionIds.find((candidate) => hyphenated(candidate) === hyphenated(name));
    if (id === undefined) throw new Error(`Unknown item "${name.trim()}" in --without.`);
    return id;
  });
  return [...new Set(declined)];
}

/** `unasked` are ratings that may still be given interactively, so their suggestions may be declined. */
export function checkDeclined(
  declined: readonly SuggestionId[],
  ratings: Ratings,
  features: readonly OptionalFeatureId[],
  unasked: readonly RatingName[] = [],
  removable: readonly OptionalFeatureId[] = [],
): void {
  const possible = new Set<string>([
    ...suggestions(ratings).map(({ id }) => id),
    ...unasked.flatMap((rating) => [...policy[rating].medium, ...policy[rating].high]),
    ...removable,
  ]);
  const selected = declined.find((id) => (features as readonly string[]).includes(id));
  if (selected !== undefined) {
    throw new Error(`"${selected}" cannot be in both --features and --without.`);
  }
  const unsuggested = declined.find((id) => !possible.has(id));
  if (unsuggested !== undefined) {
    throw new Error(`--without names "${unsuggested}", which no given rating suggests.`);
  }
}

/** Undefined without ratings, so that nothing about ratings is written. */
export function ratingRecord(
  ratings: Ratings,
  features: readonly string[],
  declined: ReadonlySet<SuggestionId>,
): RatingRecord | undefined {
  if (ratingNames.every((name) => ratings[name] === undefined)) return undefined;
  return {
    ratings,
    suggestions: suggestions(ratings).map((suggestion) => ({
      ...suggestion,
      accepted: isInstruction(suggestion.id)
        ? !declined.has(suggestion.id)
        : features.includes(suggestion.id),
    })),
  };
}

const suggestionIds: readonly SuggestionId[] = [
  ...featureCatalog.map(({ id }) => id),
  ...(Object.keys(instructions) as InstructionId[]),
];

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRatingValue = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 10;

function invalid(key: string, expected: string): never {
  throw new Error(`Cannot merge .agent-stack/manifest.json: ${key} must be ${expected}.`);
}

function readRatings(value: unknown): Ratings {
  if (value === undefined) return {};
  if (!isObject(value)) return invalid("ratings", "an object");
  return Object.fromEntries(
    Object.entries(value).map(([key, rating]) => {
      const name = ratingNames.find((candidate) => candidate === key);
      if (name === undefined) return invalid(`ratings.${key}`, `one of ${ratingNames.join(", ")}`);
      if (!isRatingValue(rating)) return invalid(`ratings.${key}`, "a number from 0 to 10");
      return [name, rating] as const;
    }),
  );
}

function readSuggestion(entry: unknown, index: number): RecordedSuggestion {
  const key = `suggestions[${index}]`;
  if (!isObject(entry)) return invalid(key, "an object");
  const id = suggestionIds.find((candidate) => candidate === entry.id);
  const rating = ratingNames.find((candidate) => candidate === entry.rating);
  const { value, accepted } = entry;
  if (id === undefined) return invalid(`${key}.id`, "a known suggestion");
  if (rating === undefined) return invalid(`${key}.rating`, `one of ${ratingNames.join(", ")}`);
  if (!isRatingValue(value)) return invalid(`${key}.value`, "a number from 0 to 10");
  if (typeof accepted !== "boolean") return invalid(`${key}.accepted`, "true or false");
  return { id, rating, value, accepted };
}

/** What an existing manifest records about ratings, checked here so nothing later has to. */
export function readRatingRecord(
  manifest: Readonly<Record<string, unknown>>,
): RatingRecord | undefined {
  const ratings = readRatings(manifest.ratings);
  const { suggestions: entries = [] } = manifest;
  if (!Array.isArray(entries)) return invalid("suggestions", "a list");
  const recorded = entries.map(readSuggestion);
  const suggested = suggestions(ratings);
  recorded.forEach(({ id, rating, value }, index) => {
    if (ratings[rating] !== value) {
      invalid(`suggestions[${index}].value`, `the same as ratings.${rating}`);
    }
    if (!suggested.some((entry) => entry.id === id && entry.rating === rating)) {
      invalid(`suggestions[${index}].id`, `one that ${rating} ${value} suggests`);
    }
  });
  return Object.keys(ratings).length === 0 ? undefined : { ratings, suggestions: recorded };
}

/**
 * A new rating replaces that rating's value and suggestions. The others keep theirs, including
 * whether an instruction was accepted. A feature is accepted when the manifest lists it in `features`
 * after the merge, also when the user has removed it by hand.
 */
export function mergeRatingRecords(
  existing: RatingRecord | undefined,
  current: RatingRecord | undefined,
  features: readonly unknown[],
): RatingRecord | undefined {
  const given: Ratings = { ...existing?.ratings, ...current?.ratings };
  const ratings: Ratings = Object.fromEntries(
    ratingNames.flatMap((name) => (given[name] === undefined ? [] : [[name, given[name]]])),
  );
  if (Object.keys(ratings).length === 0) return undefined;

  const merged = [
    ...(existing?.suggestions ?? []).filter(({ rating }) => current?.ratings[rating] === undefined),
    ...(current?.suggestions ?? []),
  ];
  return {
    ratings,
    suggestions: ratingNames
      .flatMap((name) => merged.filter(({ rating }) => rating === name))
      .map((suggestion) =>
        isInstruction(suggestion.id)
          ? suggestion
          : { ...suggestion, accepted: features.includes(suggestion.id) },
      ),
  };
}

const suggestionLine = ({ id, rating, value }: Suggestion, outcome: string): string =>
  `- ${id}: ${outcome} (${rating} ${value})${
    isInstruction(id) ? ", an agent instruction that no check enforces" : ""
  }`;

const nothingSuggested = (ratings: Ratings): readonly string[] => {
  const suggested = new Set(suggestions(ratings).map(({ rating }) => rating));
  return ratingNames.flatMap((name) =>
    ratings[name] === undefined || suggested.has(name)
      ? []
      : [`- ${name} ${ratings[name]} suggests nothing.`],
  );
};

/**
 * What the command says about this run's ratings. `selected` are the features this run resolved,
 * and `final` is what the project records afterwards, which after a merge can hold more.
 */
export function ratingReport(
  current: RatingRecord,
  final: RatingRecord,
  selected: readonly string[],
  declined: ReadonlySet<SuggestionId>,
): readonly string[] {
  const outcome = ({ id, accepted }: RecordedSuggestion): string => {
    if (!declined.has(id)) return accepted ? "added" : "not added";
    if (selected.includes(id)) return "declined, but still included as a dependency";
    const kept = final.suggestions.some((entry) => entry.id === id && entry.accepted);
    return kept ? "declined, but an earlier command already added it" : "declined";
  };
  return [
    ...nothingSuggested(current.ratings),
    ...current.suggestions.map((suggestion) => suggestionLine(suggestion, outcome(suggestion))),
  ];
}

export function readmeRatingsSection(record: RatingRecord | undefined): string {
  if (record === undefined) return "";
  const given = ratingNames.flatMap((name) =>
    record.ratings[name] === undefined ? [] : [`- ${name} ${record.ratings[name]}`],
  );
  const lines = [
    ...nothingSuggested(record.ratings),
    ...record.suggestions.map((suggestion) =>
      suggestionLine(suggestion, suggestion.accepted ? "added" : "declined"),
    ),
  ];
  return `\n## Project ratings\n\n${given.join("\n")}\n\n### Suggestions\n\n${lines.join("\n")}\n`;
}

export function agentInstructionsSection(record: RatingRecord | undefined): string {
  const paragraphs = (record?.suggestions ?? []).flatMap(({ id, accepted }) =>
    accepted && isInstruction(id) ? [`**${id}**: ${instructions[id]} No check enforces this.`] : [],
  );
  return paragraphs.length === 0
    ? ""
    : `\n## Instructions from project ratings\n\n${paragraphs.join("\n\n")}\n`;
}
