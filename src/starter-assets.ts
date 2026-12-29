/** Starter sources written into generated projects, keyed by their path there. */
export const starterAssets = {
  "oxlint.strict.d.mts": `import type { OxlintConfig } from "oxlint";

declare const strict: OxlintConfig;
export default strict;
`,
  "oxlint.strict.mjs": `import { defineConfig } from "oxlint";

export default defineConfig({
  rules: {
    "typescript/await-thenable": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-floating-promises": "error",
    "typescript/no-misused-promises": "error",
    "typescript/no-unsafe-argument": "error",
    "typescript/no-unsafe-assignment": "error",
    "typescript/no-unsafe-call": "error",
    "typescript/no-unsafe-member-access": "error",
    "typescript/no-unsafe-return": "error",
    "typescript/only-throw-error": "error",
    "typescript/switch-exhaustiveness-check": "error",
  },
  overrides: [
    {
      // Third-party code that the \`anti-slop\` feature adds, not written for these rules.
      files: ["tools/oxlint/anti-slop/**"],
      rules: { "typescript/switch-exhaustiveness-check": "off" },
    },
  ],
});
`,
  "src/ids.ts": `declare const brand: unique symbol;

/** A value that only its own constructor can make, so two kinds of ID cannot be swapped. */
export type Brand<Value, Name extends string> = Value & { readonly [brand]: Name };

export type UserId = Brand<string, "UserId">;
export type OrderId = Brand<string, "OrderId">;

const isUserId = (value: string): value is UserId => value.trim().length > 0;
const isOrderId = (value: string): value is OrderId => value.trim().length > 0;

export const userId = (value: string): UserId => {
  if (!isUserId(value)) {
    throw new Error("A user ID cannot be empty.");
  }

  return value;
};

export const orderId = (value: string): OrderId => {
  if (!isOrderId(value)) {
    throw new Error("An order ID cannot be empty.");
  }

  return value;
};
`,
  "src/result.ts": `/** A failure the caller must handle, told apart by its \`_tag\`. */
export interface TaggedError {
  readonly _tag: string;
}

export type Result<Value, Failure extends TaggedError> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly error: Failure };

export const ok = <Value>(value: Value): Result<Value, never> => ({ ok: true, value });

export const err = <Failure extends TaggedError>(error: Failure): Result<never, Failure> => ({
  error,
  ok: false,
});

/** One handler for every \`_tag\`: leaving one out is a type error. */
export type ErrorHandlers<Failure extends TaggedError, Output> = {
  readonly [Tag in Failure["_tag"]]: (error: Extract<Failure, { readonly _tag: Tag }>) => Output;
};

export function matchError<Failure extends TaggedError, Output>(
  error: Failure,
  handlers: ErrorHandlers<Failure, Output>,
): Output;
export function matchError<Output>(
  error: TaggedError,
  handlers: Readonly<Record<string, (error: TaggedError) => Output>>,
): Output {
  const handler = handlers[error._tag];

  if (handler === undefined) {
    throw new Error(\`No handler for the error "\${error._tag}".\`);
  }

  return handler(error);
}
`,
  "src/ranking.ts": `export interface Entry {
  readonly phrase: string;
  readonly count: number;
}

const byRank = (a: Entry, b: Entry): number => {
  if (a.count !== b.count) {
    return b.count - a.count;
  }

  if (a.phrase === b.phrase) {
    return 0;
  }

  return a.phrase < b.phrase ? -1 : 1;
};

/** Every entry, highest count first; equal counts are in phrase order. */
export const rank = (entries: readonly Entry[]): readonly Entry[] => entries.toSorted(byRank);
`,
  "src/poll.ts": `export type PollState = "draft" | "open" | "closed";
export type PollEvent = "open" | "close";

/** A poll opens once and closes once; any other event leaves it as it is. */
export const transition = (state: PollState, event: PollEvent): PollState => {
  if (state === "draft" && event === "open") {
    return "open";
  }

  if (state === "open" && event === "close") {
    return "closed";
  }

  return state;
};
`,
  "tests/ids.test.ts": `import { describe, expect, it } from "vitest";

import { orderId, userId } from "../src/ids.js";

describe("IDs in src/ids.ts", () => {
  it("keeps the text of an ID", () => {
    expect(userId("user-1")).toBe("user-1");
    expect(orderId("order-1")).toBe("order-1");
  });

  it("rejects an empty ID", () => {
    expect(() => userId(" ")).toThrow("A user ID cannot be empty.");
    expect(() => orderId(" ")).toThrow("An order ID cannot be empty.");
  });
});
`,
  "tests/result.test.ts": `import { describe, expect, it } from "vitest";

import { err, matchError, ok } from "../src/result.js";
import type { Result } from "../src/result.js";

type SaveError = { readonly _tag: "NotFound"; readonly id: string } | { readonly _tag: "ReadOnly" };

const explain = (error: SaveError): string =>
  matchError(error, {
    NotFound: ({ id }) => \`\${id} does not exist.\`,
    ReadOnly: () => "The record is read-only.",
  });

describe("matchError in src/result.ts", () => {
  it("runs the handler for the failure's tag", () => {
    expect(explain({ _tag: "NotFound", id: "order-1" })).toBe("order-1 does not exist.");
    expect(explain({ _tag: "ReadOnly" })).toBe("The record is read-only.");
  });

  it("tells a value from a failure", () => {
    const saved: Result<string, SaveError> = ok("saved");
    const failed: Result<string, SaveError> = err({ _tag: "ReadOnly" });

    expect(saved).toEqual({ ok: true, value: "saved" });
    expect(failed).toEqual({ error: { _tag: "ReadOnly" }, ok: false });
  });
});
`,
  "tests/ranking.test.ts": `import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import { rank } from "../src/ranking.js";

const entries = fc.array(fc.record({ count: fc.nat({ max: 5 }), phrase: fc.string() }), {
  maxLength: 20,
  size: "max",
});

describe("rank in src/ranking.ts", () => {
  it("puts the highest count first and breaks ties by phrase", () => {
    const ranked = rank([
      { count: 1, phrase: "b" },
      { count: 1, phrase: "a" },
      { count: 2, phrase: "c" },
    ]);

    expect(ranked.map(({ phrase }) => phrase)).toEqual(["c", "a", "b"]);
  });

  test.prop([entries])("keeps every entry", (input) => {
    const ranked = rank(input);

    expect(ranked).toHaveLength(input.length);
    expect(new Set(ranked)).toEqual(new Set(input));
  });

  test.prop([entries])("never puts a lower count before a higher one", (input) => {
    const counts = rank(input).map(({ count }) => count);

    expect(counts).toEqual(counts.toSorted((a, b) => b - a));
  });
});
`,
  "tests/poll.test.ts": `import { assert as assertProperty, commands, constantFrom, modelRun, property } from "fast-check";
import type { Command } from "fast-check";
import { describe, expect, it } from "vitest";

import { transition } from "../src/poll.js";
import type { PollEvent, PollState } from "../src/poll.js";

interface Poll {
  state: PollState;
}

interface Run {
  readonly model: Poll;
  readonly real: Poll;
}

/** The rules, written apart from the code: from each state, the events that move it. */
const allowed: Readonly<Record<PollState, Partial<Record<PollEvent, PollState>>>> = {
  closed: {},
  draft: { open: "open" },
  open: { close: "closed" },
};

const start = (): Run => ({ model: { state: "draft" }, real: { state: "draft" } });

const send = (event: PollEvent): Command<Poll, Poll> => ({
  check: () => true,
  run: (model, real) => {
    model.state = allowed[model.state][event] ?? model.state;
    real.state = transition(real.state, event);
    expect(real.state).toBe(model.state);
  },
  toString: () => event,
});

describe("transition in src/poll.ts", () => {
  it("follows the model for any sequence of events", () => {
    const events = constantFrom<PollEvent[]>("open", "close").map(send);

    assertProperty(
      property(commands([events]), (sequence) => {
        modelRun(start, sequence);
      }),
    );
  });
});
`,
} as const;
