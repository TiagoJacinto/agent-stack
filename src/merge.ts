import type { Node, ObjectExpression } from "@babel/types";
import { subset, validRange } from "semver";
import { appendResolutionHistory, normalizeManifest, type ManifestV2 } from "./manifest.js";

import {
  appendMembers,
  arrayLiteral,
  configObject,
  declaredNames,
  defaultExport,
  defineConfigCalls,
  endOf,
  exportedValues,
  importStatements,
  insertBefore,
  insertProperty,
  lineEnding,
  lookupProperty,
  namedMember,
  objectLiteral,
  objectMembers,
  parseModule,
  splice,
  startOf,
  stringValue,
  textOf,
  withoutTypes,
  type ImportBinding,
  type ImportStatement,
  type Module,
} from "./module-source.js";

export interface Reconciliation {
  readonly content: string;
  readonly changed: boolean;
  readonly conflicts: readonly string[];
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };

const markdownStart = "<!-- agent-stack:start -->";
const markdownEnd = "<!-- agent-stack:end -->";

export function prepareNewFile(relativePath: string, generatedContent: string): string {
  if (relativePath.endsWith(".md")) return mergeMarkdown("", generatedContent, false);
  return generatedContent;
}

export function reconcileFile(
  relativePath: string,
  existingContent: string,
  generatedContent: string,
  { keepLineEndings }: { readonly keepLineEndings: boolean } = { keepLineEndings: false },
): Reconciliation {
  if (existingContent === generatedContent) {
    return { content: existingContent, changed: false, conflicts: [] };
  }

  if (relativePath === "tsconfig.json" || relativePath === "tsconfig.build.json") {
    return mergeJsonFile(relativePath, existingContent, generatedContent);
  }
  if (relativePath === ".agent-stack/manifest.json") {
    return reconciled(mergeManifest(existingContent, generatedContent));
  }
  if (relativePath === ".agent-stack/commands.json") {
    return reconciled(generatedContent);
  }
  if (relativePath === ".agent-stack/progress.json") {
    return reconciled(mergePreservingExisting(existingContent, generatedContent));
  }
  if (relativePath === ".gitignore") {
    return reconciled(mergeGitignore(existingContent, generatedContent));
  }
  if (relativePath.endsWith(".md")) {
    return reconciled(mergeMarkdown(existingContent, generatedContent, keepLineEndings));
  }
  const mergeConfig = moduleMerges[relativePath];
  if (mergeConfig !== undefined) {
    return mergeModule(relativePath, existingContent, () =>
      mergeConfig(existingContent, generatedContent),
    );
  }
  if (relativePath === ".github/workflows/ci.yml") {
    return mergeCiWorkflow(existingContent, generatedContent);
  }

  // Starters the user is expected to edit are theirs once they exist.
  if (
    relativePath === "oxlint.strict.mjs" ||
    relativePath === "oxlint.strict.d.mts" ||
    (relativePath === "src/result.ts" && exportsMatchError(existingContent))
  ) {
    return { content: existingContent, changed: false, conflicts: [] };
  }

  return {
    content: existingContent,
    changed: false,
    conflicts: [relativePath],
  };
}

const moduleMerges: Readonly<
  Record<string, (existingContent: string, generatedContent: string) => Reconciliation>
> = {
  "oxlint.config.ts": mergeOxlintConfig,
  "eslint.config.mjs": mergeEslintConfig,
  "vitest.config.ts": mergeVitestConfig,
  "stryker.config.mjs": mergeStrykerConfig,
};

function exportsMatchError(content: string): boolean {
  try {
    return exportedValues(parseModule(content)).includes("matchError");
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

function reconciled(content: string): Reconciliation {
  return { content, changed: true, conflicts: [] };
}

function mergeJsonFile(
  relativePath: string,
  existingContent: string,
  generatedContent: string,
): Reconciliation {
  const existing = parseJsonObject(relativePath, existingContent);
  const generated = parseJsonObject(relativePath, generatedContent);
  const conflicts: string[] = [];
  const merged = mergeJsonValue(existing, generated, relativePath, conflicts);
  if (relativePath === "tsconfig.json" && isJsonObject(merged)) {
    const compilerOptions = merged.compilerOptions;
    if (isJsonObject(compilerOptions) && compilerOptions.paths !== undefined) {
      compilerOptions.baseUrl ??= ".";
    }
  }

  return {
    content: `${JSON.stringify(merged, null, 2)}\n`,
    changed: conflicts.length === 0,
    conflicts,
  };
}

export function parseJsonObject(relativePath: string, content: string): JsonObject {
  try {
    const normalized = removeJsonTrailingCommas(stripJsonComments(content));
    const parsed: unknown = JSON.parse(normalized);
    if (!isJsonObject(parsed)) throw new Error("the root value is not an object");
    return parsed;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot merge ${relativePath}: ${detail}`);
  }
}

function stripJsonComments(content: string): string {
  let result = "";
  let quote = "";
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index] ?? "";
    const nextCharacter = content[index + 1] ?? "";
    if (lineComment) {
      if (character === "\n") {
        lineComment = false;
        result += character;
      } else {
        result += " ";
      }
      continue;
    }
    if (blockComment) {
      if (character === "*" && nextCharacter === "/") {
        blockComment = false;
        result += "  ";
        index += 1;
      } else {
        result += character === "\n" ? "\n" : " ";
      }
      continue;
    }
    if (quote.length > 0) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"') {
      quote = character;
      result += character;
    } else if (character === "/" && nextCharacter === "/") {
      lineComment = true;
      result += "  ";
      index += 1;
    } else if (character === "/" && nextCharacter === "*") {
      blockComment = true;
      result += "  ";
      index += 1;
    } else {
      result += character;
    }
  }
  return result;
}

function removeJsonTrailingCommas(content: string): string {
  let result = "";
  let quote = "";
  let escaped = false;
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index] ?? "";
    if (quote.length > 0) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"') {
      quote = character;
      result += character;
      continue;
    }
    if (character === ",") {
      let next = index + 1;
      while (/\s/.test(content[next] ?? "")) next += 1;
      if (content[next] === "}" || content[next] === "]") continue;
    }
    result += character;
  }
  return result;
}

function mergeJsonValue(
  existing: JsonValue,
  generated: JsonValue,
  path: string,
  conflicts: string[],
): JsonValue {
  if (isJsonObject(existing) && isJsonObject(generated)) {
    const merged: JsonObject = { ...generated };
    for (const [key, existingValue] of Object.entries(existing)) {
      const generatedValue = generated[key];
      merged[key] =
        generatedValue === undefined
          ? existingValue
          : mergeJsonValue(existingValue, generatedValue, `${path}.${key}`, conflicts);
    }
    return merged;
  }

  if (Array.isArray(existing) && Array.isArray(generated)) {
    return uniqueJsonValues([...generated, ...existing]);
  }

  if (Object.is(existing, generated)) return existing;
  conflicts.push(path);
  return existing;
}

/** The oldest versions that run the strict rules, found by running them. */
const strictLintVersions = { oxlint: ">=1.51.0", "oxlint-tsgolint": ">=0.14.1" } as const;

/** Existing versions that cannot run the strict rules, or that allow one that cannot. */
function strictLintConflicts(existing: JsonObject): readonly string[] {
  return ["dependencies", "devDependencies"].flatMap((section) => {
    const packages = existing[section];
    if (!isJsonObject(packages)) return [];
    return Object.entries(strictLintVersions).flatMap(([name, needed]) => {
      const version = packages[name];
      if (version === undefined || version === "latest") return [];
      const range = typeof version === "string" ? validRange(version) : null;
      return range !== null && subset(range, needed)
        ? []
        : [
            `package.json.${section}.${name}: strict-lint needs ${needed}, found ${String(version)}`,
          ];
    });
  });
}

/**
 * Adds what is missing and keeps what exists, except the scripts for which `isGenerated` holds:
 * those become the ones generated now.
 */
export function mergePackageJson(
  existingContent: string,
  generatedContent: string,
  isGenerated: (name: string, script: JsonValue) => boolean,
): Reconciliation {
  const existing = parseJsonObject("package.json", existingContent);
  const generated = parseJsonObject("package.json", generatedContent);
  const strictLint =
    isJsonObject(generated.devDependencies) &&
    generated.devDependencies["oxlint-tsgolint"] !== undefined;
  const conflicts = strictLint ? strictLintConflicts(existing) : [];
  if (conflicts.length > 0) return conflicting(existingContent, ...conflicts);
  const merged: JsonObject = { ...generated, ...existing };

  for (const key of ["scripts", "dependencies", "devDependencies"]) {
    if (merged[key] === undefined) continue;
    merged[key] = mergePreservingExistingValue(generated[key], existing[key]);
  }

  const scripts = isJsonObject(merged.scripts) ? merged.scripts : undefined;
  const existingScripts = isJsonObject(existing.scripts) ? existing.scripts : undefined;
  if (scripts?.test === "vitest run" && existingScripts?.test === undefined) {
    scripts.test = "vitest run --passWithNoTests";
  }
  if (scripts && existingScripts && isJsonObject(generated.scripts)) {
    const replaced = Object.entries(generated.scripts).filter(([name]) => {
      const script = existingScripts[name];
      return script !== undefined && isGenerated(name, script);
    });
    Object.assign(scripts, Object.fromEntries(replaced));
  }

  return reconciled(`${JSON.stringify(merged, null, 2)}\n`);
}

function mergeManifest(existingContent: string, generatedContent: string): string {
  const existing = normalizeManifest(
    parseJsonObject(".agent-stack/manifest.json", existingContent),
  );
  const generated = normalizeManifest(
    parseJsonObject(".agent-stack/manifest.json", generatedContent),
  );
  const generatedSnapshot = generated.resolutionHistory.at(-1);
  const history =
    generatedSnapshot === undefined
      ? existing.resolutionHistory
      : appendResolutionHistory(existing.resolutionHistory, generatedSnapshot);
  const presets = [...new Set([...(existing.presets ?? []), ...(generated.presets ?? [])])];
  const keptOmitted = [
    ...new Set([...existing.selection.omitted, ...generated.selection.omitted]),
  ].filter((id) => !generated.features.includes(id));
  const merged: ManifestV2 = {
    ...generated,
    managedFiles: { ...existing.managedFiles, ...generated.managedFiles },
    ...(existing.initialPreset !== undefined && generated.initialPreset === undefined
      ? { initialPreset: existing.initialPreset }
      : {}),
    ...(presets.length === 0 ? {} : { presets }),
    selection: {
      ...generated.selection,
      ...(presets.length === 0 ? {} : { presets }),
      omitted: keptOmitted,
    },
    resolutionHistory: history,
    ...(generated.ratings === undefined && existing.ratings !== undefined
      ? { ratings: existing.ratings }
      : {}),
    ...(generated.suggestions === undefined && existing.suggestions !== undefined
      ? { suggestions: existing.suggestions }
      : {}),
  };
  return `${JSON.stringify(merged, null, 2)}\n`;
}

function mergePreservingExisting(existingContent: string, generatedContent: string): string {
  const existing = parseJsonObject("JSON artifact", existingContent);
  const generated = parseJsonObject("JSON artifact", generatedContent);
  return `${JSON.stringify(mergePreservingExistingValue(generated, existing), null, 2)}\n`;
}

function mergePreservingExistingValue(
  generated: JsonValue | undefined,
  existing: JsonValue | undefined,
): JsonValue {
  if (generated === undefined) return existing ?? null;
  if (existing === undefined) return generated;
  if (isJsonObject(generated) && isJsonObject(existing)) {
    const merged: JsonObject = { ...generated, ...existing };
    for (const [key, generatedValue] of Object.entries(generated)) {
      merged[key] = mergePreservingExistingValue(generatedValue, existing[key]);
    }
    return merged;
  }
  if (Array.isArray(generated) && Array.isArray(existing)) {
    return uniqueJsonValues([...generated, ...existing]);
  }
  return existing;
}

function mergeGitignore(existingContent: string, generatedContent: string): string {
  const existingLines = existingContent.split(/\r?\n/).filter((line) => line.length > 0);
  const existingSet = new Set(existingLines);
  const additions = generatedContent
    .split(/\r?\n/)
    .filter((line) => line.length > 0 && !existingSet.has(line));
  return `${[...existingLines, ...additions].join("\n")}\n`;
}

function managedBlockPattern(): RegExp {
  return new RegExp(`${escapeRegExp(markdownStart)}[\\s\\S]*?${escapeRegExp(markdownEnd)}`);
}

/**
 * Swaps a generated section for its new text, or removes it when that is empty. A section counts
 * only while it is exactly as generated: after any edit it is the user's. Other line endings or a
 * missing final newline are not edits, and are kept. Neither is a heading right below the section.
 * The new text takes the place of one old copy, the managed block's if it has one, and other copies
 * are removed.
 */
export function replaceSection(content: string, previous: string, next: string): string {
  if (previous === "" || previous === next) return content;
  if (!content.endsWith("\n")) {
    return replaceSection(`${content}\n`, previous, next).replace(/\r?\n$/, "");
  }
  const anyEnding = escapeRegExp(previous).replaceAll("\n", "\\r?\\n");
  const unedited = new RegExp(`${anyEnding}(?=$|\\r?\\n|<!--|#{1,6} )`, "g");
  const block = managedBlockPattern().exec(content);
  const parts =
    block === null
      ? [content]
      : [content.slice(0, block.index), block[0], content.slice(block.index + block[0].length)];
  const inBlock = block !== null && block[0].search(unedited) >= 0;
  const target = inBlock ? 1 : parts.findIndex((part) => part.search(unedited) >= 0);
  return parts
    .map((part, index) => {
      let replacement = index === target ? next : "";
      return part.replace(unedited, (section) => {
        const written = withLineEnding(replacement, mainLineEnding(section));
        replacement = "";
        return written;
      });
    })
    .join("");
}

/** Which ending most lines have, so that one stray line does not decide for the whole text. */
function mainLineEnding(content: string): string {
  const lines = content.split("\n").length - 1;
  const crlfLines = content.split("\r\n").length - 1;
  return crlfLines * 2 > lines ? "\r\n" : "\n";
}

function withLineEnding(content: string, ending: string): string {
  return content.replace(/\r?\n/g, ending);
}

/**
 * To keep line endings, the block takes those of the block it replaces or the file it joins, and a
 * file that differs from the generated one only in them is left alone.
 */
function mergeMarkdown(
  existingContent: string,
  generatedContent: string,
  keepLineEndings: boolean,
): string {
  const managedBlock = managedBlockPattern();
  const userContent = existingContent.trimEnd();
  if (keepLineEndings && withLineEnding(userContent, "\n") === generatedContent.trimEnd()) {
    return existingContent;
  }
  const existingBlock = managedBlock.exec(existingContent)?.[0];
  const ending = keepLineEndings ? mainLineEnding(existingBlock ?? userContent) : "\n";
  const block = withLineEnding(
    `${markdownStart}\n${generatedContent.trim()}\n${markdownEnd}`,
    ending,
  );
  return existingBlock === undefined
    ? `${userContent}${ending}${ending}${block}${ending}`
    : existingContent.replace(managedBlock, block);
}

type Entry = { readonly text: string; readonly key: string };
type Locate = (module: Module) => ObjectExpression | undefined;

/** Edits a config that is source code, or reports it when it cannot be read as a module. */
function mergeModule(
  relativePath: string,
  existingContent: string,
  merge: () => Reconciliation,
): Reconciliation {
  try {
    const merged = merge();
    return merged.conflicts.length === 0
      ? merged
      : { ...merged, content: existingContent, changed: false };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return conflicting(existingContent, `${relativePath}: ${error.message}`);
  }
}

function conflicting(content: string, ...conflicts: readonly string[]): Reconciliation {
  return { content, changed: false, conflicts };
}

function mergeOxlintConfig(existingContent: string, generatedContent: string): Reconciliation {
  const existing = parseModule(existingContent);
  const generated = parseModule(generatedContent);
  const generatedConfig = configObject(generated);
  const usesDefineConfig = defineConfigCalls(existing.program).length > 0;
  const imports = mergeImports(
    existing,
    importStatements(generated).filter(
      ({ bindings }) => usesDefineConfig || bindings.every(({ source }) => source !== "oxlint"),
    ),
    "oxlint.config.ts",
  );
  if (imports.conflicts.length > 0) return imports;
  if (configObject(parseModule(imports.content)) === undefined) {
    return conflicting(existingContent, "oxlint.config.ts");
  }

  const presets = elementsOf(generated, namedMember(generatedConfig, "extends")?.value)
    .map(({ text }) => resolveImportedIdentifier(text, generated, parseModule(imports.content)))
    .map((text) => ({ text, key: text }));
  const extended = mergeArrayProperty(
    imports.content,
    configObject,
    "extends",
    presets,
    "oxlint.config.ts.extends",
    isStrictPreset,
  );
  if (extended.conflicts.length > 0) return extended;

  const plugins = mergePlugins(extended.content, pluginEntries(generated));
  if (plugins.conflicts.length > 0) return plugins;

  const content = addMissingProperties(plugins.content, generated, ["ignorePatterns"]);
  return namedMember(generatedConfig, "options") === undefined
    ? reconciled(content)
    : mergeTypeAware(content);
}

/** The strict rules stay the last preset, so that no other one can turn them off. */
function isStrictPreset(module: Module, node: Node): boolean {
  return importStatements(module)
    .flatMap(({ bindings }) => bindings)
    .some(
      ({ local, source }) =>
        source === "./oxlint.strict.mjs" && node.type === "Identifier" && node.name === local,
    );
}

function mergeTypeAware(content: string): Reconciliation {
  const module = parseModule(content);
  const config = configObject(module);
  if (config === undefined) return conflicting(content, "oxlint.config.ts");
  const options = lookupProperty(config, "options");
  if (options.kind === "absent") {
    return reconciled(
      insertProperty(module, config, "options: { typeAware: true }", { ownLine: true }),
    );
  }

  const object = options.kind === "literal" ? objectLiteral(options.value) : undefined;
  if (object === undefined) return conflicting(content, "oxlint.config.ts.options");

  const typeAware = lookupProperty(object, "typeAware");
  if (typeAware.kind === "absent") {
    return reconciled(insertProperty(module, object, "typeAware: true"));
  }
  const value = typeAware.kind === "literal" ? withoutTypes(typeAware.value) : undefined;
  return value?.type === "BooleanLiteral" && value.value
    ? reconciled(content)
    : conflicting(content, "oxlint.config.ts.options.typeAware");
}

/** Gives an existing Stryker config a failing score, or says why that cannot be done safely. */
function mergeThresholds(content: string): Reconciliation {
  const module = parseModule(content);
  const config = configObject(module);
  if (config === undefined) return conflicting(content, "stryker.config.mjs:export default");
  const thresholds = lookupProperty(config, "thresholds");
  // The whole generated property, `break` included, is added with the other missing ones.
  if (thresholds.kind === "absent") return reconciled(content);

  const object = thresholds.kind === "literal" ? objectLiteral(thresholds.value) : undefined;
  if (object === undefined) return conflicting(content, "stryker.config.mjs.thresholds");

  const minimum = lookupProperty(object, "break");
  if (minimum.kind === "absent") return reconciled(insertProperty(module, object, "break: 60"));
  const value = minimum.kind === "literal" ? withoutTypes(minimum.value) : undefined;
  return value?.type === "NumericLiteral" && value.value >= 60
    ? reconciled(content)
    : conflicting(content, "stryker.config.mjs.thresholds.break");
}

function mergeEslintConfig(existingContent: string, generatedContent: string): Reconciliation {
  const generatedImports = importStatements(parseModule(generatedContent));
  if (generatedImports.length === 0) return reconciled(existingContent);

  const imports = mergeImports(parseModule(existingContent), generatedImports, "eslint.config.mjs");
  if (imports.conflicts.length > 0) return imports;

  const module = parseModule(imports.content);
  const exported = defaultExport(module)?.declaration;
  if (
    exported === undefined ||
    exported.type === "FunctionDeclaration" ||
    exported.type === "ClassDeclaration" ||
    exported.type === "TSDeclareFunction"
  ) {
    return conflicting(existingContent, "eslint.config.mjs:export default");
  }

  const coreLocals = importStatements(module)
    .flatMap(({ bindings }) => bindings)
    .filter(({ source }) => source === "ultracite/eslint/core")
    .map(({ local }) => local);
  const isCore = (node: Node | null): boolean =>
    node?.type === "Identifier" && coreLocals.includes(node.name);
  const list = arrayLiteral(exported);
  if (isCore(withoutTypes(exported)) || list?.elements.some(isCore))
    return reconciled(module.content);

  const core = coreLocals[0] ?? "core";
  if (list !== undefined) return reconciled(appendMembers(module, list, [core]));
  return reconciled(
    module.content.slice(0, startOf(exported)) +
      `[${textOf(module, exported)}, ${core}]` +
      module.content.slice(endOf(exported)),
  );
}

function mergeVitestConfig(existingContent: string, generatedContent: string): Reconciliation {
  const generated = parseModule(generatedContent);
  const imports = mergeImports(
    parseModule(existingContent),
    importStatements(generated),
    "vitest.config.ts",
  );
  if (imports.conflicts.length > 0) return imports;

  const testObject: Locate = (module) =>
    objectLiteral(namedMember(configObject(module), "test")?.value);
  const include = elementsOf(generated, namedMember(testObject(generated), "include")?.value);
  const module = parseModule(imports.content);
  const config = configObject(module);
  if (
    config === undefined ||
    (namedMember(config, "test") !== undefined && testObject(module) === undefined)
  ) {
    return conflicting(existingContent, "vitest.config.ts:test");
  }

  if (testObject(module) === undefined) {
    const entries = include.map(({ text }) => text).join(", ");
    return reconciled(
      insertProperty(module, config, `test: {\n  include: [${entries}],\n}`, { ownLine: true }),
    );
  }
  return mergeArrayProperty(
    imports.content,
    testObject,
    "include",
    include,
    "vitest.config.ts:test.include",
  );
}

function mergeStrykerConfig(existingContent: string, generatedContent: string): Reconciliation {
  if (configObject(parseModule(existingContent)) === undefined) {
    return conflicting(existingContent, "stryker.config.mjs:export default");
  }
  const generated = parseModule(generatedContent);
  const generatedConfig = configObject(generated);
  const merged = ["plugins", "reporters", "mutate"].reduce<Reconciliation>((previous, property) => {
    const next = mergeArrayProperty(
      previous.content,
      configObject,
      property,
      elementsOf(generated, namedMember(generatedConfig, property)?.value),
      `stryker.config.mjs.${property}`,
    );
    return { ...next, conflicts: [...previous.conflicts, ...next.conflicts] };
  }, reconciled(existingContent));
  const thresholds = mergeThresholds(merged.content);
  const conflicts = [...merged.conflicts, ...thresholds.conflicts];
  if (conflicts.length > 0) return conflicting(existingContent, ...conflicts);

  const properties = objectMembers(generatedConfig).flatMap(({ key }) => key ?? []);
  return reconciled(addMissingProperties(thresholds.content, generated, properties));
}

/** Copies the named properties of the generated config that the existing one does not have. */
function addMissingProperties(
  content: string,
  generated: Module,
  names: readonly string[],
): string {
  return names.reduce((merged, name) => {
    const module = parseModule(merged);
    const config = configObject(module);
    const value = namedMember(configObject(generated), name)?.value;
    if (config === undefined || value === undefined || namedMember(config, name) !== undefined) {
      return merged;
    }
    const property = `${name}: ${textOf(generated, value)}`;
    return insertProperty(module, config, property, { ownLine: true });
  }, content);
}

function normalizeInlineYamlSection(lines: string[], section: YamlSection): string[] {
  const line = lines[section.start] ?? "";
  const replacement = normalizeInlineYamlMapLine(line);
  if (replacement.length === 1 && replacement[0] === line) return lines;
  lines.splice(section.start, section.end - section.start, ...replacement);
  return lines;
}

function normalizeInlineYamlMapLine(line: string): string[] {
  const indentation = line.match(/^\s*/)?.[0] ?? "";
  const keyValue = line.slice(indentation.length);
  const separator = inlineYamlColon(keyValue);
  if (separator < 0) return [line];
  const key = normalizeYamlScalar(keyValue.slice(0, separator));
  const rawValue = keyValue.slice(separator + 1).trim();
  const commentStart = yamlCommentStart(rawValue);
  const value = (commentStart < 0 ? rawValue : rawValue.slice(0, commentStart)).trim();
  if (!value.startsWith("{") || !value.endsWith("}")) return [line];
  const comment = commentStart < 0 ? "" : ` ${rawValue.slice(commentStart).trim()}`;
  return [
    `${indentation}${key}:${comment}`,
    ...inlineYamlProperties(value).map((entry) => `${indentation}  ${entry}`),
  ];
}

const workflowPath = ".github/workflows/ci.yml";

function mergeCiWorkflow(existingContent: string, generatedContent: string): Reconciliation {
  const generatedLines = generatedContent.split("\n");
  const mutationStep = generatedLines.find(runsMutation);
  if (mutationStep === undefined) {
    return reconciled(mergeWorkflow(existingContent, generatedContent));
  }
  const otherSteps = generatedLines.filter((line) => line !== mutationStep).join("\n");
  return addMutationStep(
    mergeWorkflow(existingContent, otherSteps),
    mutationStep.replace(/^\s*- run: /, ""),
  );
}

/** Adds a step that runs `command` to the job that runs the checks, unless one already does. */
export function addMutationStep(
  existingContent: string | undefined,
  command: string,
): Reconciliation {
  if (existingContent === undefined) {
    return conflicting(
      "",
      `${workflowPath}: missing, so "${command}" cannot be added. Restore it, or remove github-actions from .agent-stack/manifest.json`,
    );
  }
  if (existingContent.split("\n").some(runsMutation)) return reconciled(existingContent);

  const child = (
    parent: YamlSection | undefined,
    indentation: number,
    name: string,
  ): YamlSection | undefined => {
    const found = yamlSections(parent?.block ?? "", indentation).find(
      (section) => section.name === name,
    );
    return parent && found
      ? { ...found, start: parent.start + found.start, end: parent.start + found.end }
      : undefined;
  };
  const jobs = yamlSections(existingContent, 0).find(({ name }) => name === "jobs");
  const steps = child(child(jobs, 2, "verify"), 4, "steps");
  const stepLines = steps?.block.split("\n").slice(1) ?? [];
  const indentation = stepLines
    .map((line) => /^(\s*)- /.exec(line)?.[1])
    .find((found) => found !== undefined);
  if (steps === undefined || indentation === undefined) {
    return conflicting(existingContent, `${workflowPath}:jobs.verify.steps: add "${command}"`);
  }

  // Blank lines and comments after the last step belong to what follows it.
  const lastLine = stepLines.findLastIndex(
    (line) => line.trim().length > 0 && !line.trimStart().startsWith("#"),
  );
  const added = `${indentation}- run: ${command}${existingContent.includes("\r\n") ? "\r" : ""}`;
  const lines = existingContent.split("\n").toSpliced(steps.start + lastLine + 2, 0, added);
  return reconciled(lines.join("\n"));
}

function runsMutation(line: string): boolean {
  if (/^\s*(?:-\s+)?name\s*:/.test(line)) return false;
  return /\b(?:(?:pnpm|bun|npm|yarn)(?:\s+run)?\s+mutation|stryker\s+run)(?![\w:-])/.test(
    line.replace(/(?:^|\s)#.*/, ""),
  );
}

function mergeWorkflow(existingContent: string, generatedContent: string): string {
  let lines = existingContent.split("\n");
  const existingOn = yamlSections(lines.join("\n"), 0).find((section) => section.name === "on");
  if (existingOn !== undefined) lines = normalizeFlowWorkflowTriggers(lines, existingOn);
  for (const section of yamlSections(generatedContent, 0)) {
    if (section.name === "name") continue;
    const existingSection = yamlSections(lines.join("\n"), 0).find(
      (candidate) => candidate.name === section.name,
    );
    if (existingSection === undefined) {
      lines = appendYamlBlock(lines, section.block);
      continue;
    }
    if (section.name === "on" || section.name === "jobs" || section.name === "permissions") {
      if (section.name === "permissions") {
        lines = normalizeInlineYamlSection(lines, existingSection);
      }
      lines = mergeYamlChildren(
        lines,
        existingSection.name,
        section.block,
        section.name === "jobs",
      );
    }
  }
  return lines.join("\n");
}

function normalizeFlowWorkflowTriggers(lines: string[], section: YamlSection): string[] {
  const line = lines[section.start] ?? "";
  const indentation = line.match(/^\s*/)?.[0] ?? "";
  const keyValue = line.slice(indentation.length);
  const separator = inlineYamlColon(keyValue);
  if (separator < 0 || normalizeYamlScalar(keyValue.slice(0, separator)) !== "on") return lines;
  const inlineValue = keyValue.slice(separator + 1).trim();
  const commentStart = yamlCommentStart(inlineValue);
  const value = (commentStart < 0 ? inlineValue : inlineValue.slice(0, commentStart)).trim();
  const comment = commentStart < 0 ? "" : ` ${inlineValue.slice(commentStart).trim()}`;
  const triggers = inlineWorkflowTriggers(value);
  if (triggers.length === 0 && value.length === 0) return lines;
  const replacement = [
    `${indentation}on:`,
    ...triggers.flatMap(({ name, configuration }, index) => [
      `${indentation}  ${name}:${index === 0 ? comment : ""}`,
      ...inlineYamlProperties(configuration).map((entry) => `${indentation}    ${entry}`),
    ]),
  ];
  lines.splice(section.start, section.end - section.start, ...replacement);
  return lines;
}

type InlineWorkflowTrigger = {
  readonly name: string;
  readonly configuration?: string;
};

function inlineWorkflowTriggers(value: string): InlineWorkflowTrigger[] {
  if (value.startsWith("[") && value.endsWith("]")) {
    return value
      .slice(1, -1)
      .split(",")
      .map((trigger) => ({ name: normalizeYamlScalar(trigger) }))
      .filter(({ name }) => name.length > 0);
  }
  if (value.startsWith("{") && value.endsWith("}")) {
    return splitInlineYamlEntries(value.slice(1, -1)).flatMap((entry) => {
      const separator = inlineYamlColon(entry);
      if (separator < 0) return [];
      const name = normalizeYamlScalar(entry.slice(0, separator));
      if (name.length === 0) return [];
      const configuration = entry.slice(separator + 1).trim();
      return [{ name, ...(configuration.length === 0 ? {} : { configuration }) }];
    });
  }
  const name = normalizeYamlScalar(value);
  return name.length === 0 ? [] : [{ name }];
}

function inlineYamlProperties(value: string | undefined): string[] {
  if (value === undefined || !value.startsWith("{") || !value.endsWith("}")) return [];
  return splitInlineYamlEntries(value.slice(1, -1));
}

function splitInlineYamlEntries(value: string): string[] {
  const entries: string[] = [];
  let start = 0;
  let curlyDepth = 0;
  let bracketDepth = 0;
  let quote = "";
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote.length > 0) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "{") curlyDepth += 1;
    if (character === "}") curlyDepth -= 1;
    if (character === "[") bracketDepth += 1;
    if (character === "]") bracketDepth -= 1;
    if (character === "," && curlyDepth === 0 && bracketDepth === 0) {
      entries.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  const last = value.slice(start).trim();
  if (last.length > 0) entries.push(last);
  return entries;
}

function inlineYamlColon(value: string): number {
  let curlyDepth = 0;
  let bracketDepth = 0;
  let quote = "";
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote.length > 0) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "{") curlyDepth += 1;
    if (character === "}") curlyDepth -= 1;
    if (character === "[") bracketDepth += 1;
    if (character === "]") bracketDepth -= 1;
    if (character === ":" && curlyDepth === 0 && bracketDepth === 0) return index;
  }
  return -1;
}

function yamlCommentStart(value: string): number {
  let quote = "";
  let escaped = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote.length > 0) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === "#") return index;
  }
  return -1;
}

function yamlValueWithoutComment(value: string): string {
  const commentStart = yamlCommentStart(value);
  return commentStart < 0 ? value : value.slice(0, commentStart);
}

type YamlSection = {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly block: string;
};

function yamlSections(content: string, indentation: number): YamlSection[] {
  const lines = content.split("\n");
  const sections: YamlSection[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const name = yamlKey(lines[index] ?? "", indentation);
    if (name === undefined) continue;
    const next = lines.findIndex(
      (line, candidateIndex) => candidateIndex > index && yamlKey(line, indentation) !== undefined,
    );
    const end = next < 0 ? lines.length : next;
    sections.push({
      name,
      start: index,
      end,
      block: lines.slice(index, end).join("\n"),
    });
  }
  return sections;
}

function yamlKey(line: string, indentation: number): string | undefined {
  const leadingWhitespace = line.match(/^\s*/)?.[0].length ?? 0;
  if (leadingWhitespace !== indentation) return undefined;
  const value = yamlValueWithoutComment(line.slice(indentation)).trim();
  if (value.startsWith("-")) return undefined;
  const separator = inlineYamlColon(value);
  if (separator <= 0) return undefined;
  const name = normalizeYamlScalar(value.slice(0, separator));
  return name.length > 0 && !name.includes(" ") ? name : undefined;
}

function mergeYamlChildren(
  lines: string[],
  sectionName: string,
  generatedBlock: string,
  mergeSteps: boolean,
): string[] {
  let merged = [...lines];
  for (const generatedChild of yamlSections(generatedBlock, 2)) {
    const currentSection = yamlSections(merged.join("\n"), 0).find(
      (section) => section.name === sectionName,
    );
    if (currentSection === undefined) continue;
    const currentBlock = merged.slice(currentSection.start, currentSection.end).join("\n");
    const existingChild = yamlSections(currentBlock, 2).find(
      (child) => child.name === generatedChild.name,
    );
    if (existingChild === undefined) {
      merged.splice(currentSection.end, 0, ...generatedChild.block.split("\n"), "");
      continue;
    }
    if (!mergeSteps && generatedChild.name === "push") {
      merged = mergeWorkflowBranches(merged, currentSection, existingChild, generatedChild);
    }
    if (mergeSteps && generatedChild.name === "verify") {
      merged = mergeWorkflowSteps(merged, currentSection, existingChild, generatedChild);
    }
  }
  return merged;
}

type YamlBranches = {
  readonly start: number;
  readonly end: number;
  readonly indentation: string;
  readonly branches: readonly string[];
  readonly comment: string;
  readonly style: "flow" | "block";
};

function yamlBranches(content: string): YamlBranches | undefined {
  const lines = content.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const indentationLength = line.match(/^\s*/)?.[0].length ?? 0;
    if (yamlKey(line, indentationLength) !== "branches") continue;
    const indentation = line.slice(0, indentationLength);
    const keyValue = line.slice(indentationLength);
    const separator = inlineYamlColon(keyValue);
    if (separator < 0) continue;
    const rawValue = keyValue.slice(separator + 1).trim();
    const commentStart = yamlCommentStart(rawValue);
    const value = (commentStart < 0 ? rawValue : rawValue.slice(0, commentStart)).trim();
    const comment = commentStart < 0 ? "" : ` ${rawValue.slice(commentStart).trim()}`;
    if (value.startsWith("[") && value.endsWith("]")) {
      return {
        start: index,
        end: index + 1,
        indentation,
        branches: splitInlineYamlEntries(value.slice(1, -1))
          .map((branch) => normalizeYamlScalar(branch))
          .filter((branch) => branch.length > 0),
        style: "flow",
        comment,
      };
    }
    if (value.length > 0) continue;
    const branches: string[] = [];
    let end = index + 1;
    for (; end < lines.length; end += 1) {
      const branch = /^(\s+)-\s*(.+)$/.exec(lines[end] ?? "");
      if (branch === null || (branch[1]?.length ?? 0) <= indentation.length) break;
      const normalized = normalizeYamlScalar(branch[2] ?? "");
      if (normalized.length > 0) branches.push(normalized);
    }
    return { start: index, end, indentation, branches, style: "block", comment: "" };
  }
  return undefined;
}

function normalizeYamlScalar(value: string): string {
  const trimmed = yamlValueWithoutComment(value).trim();
  const first = trimmed[0];
  const last = trimmed.at(-1);
  if (trimmed.length >= 2 && ((first === "'" && last === "'") || (first === '"' && last === '"'))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function mergeWorkflowBranches(
  lines: string[],
  onSection: YamlSection,
  existingPush: YamlSection,
  generatedPush: YamlSection,
): string[] {
  const pushStart = onSection.start + existingPush.start;
  const pushEnd = onSection.start + existingPush.end;
  let existingLines = lines.slice(pushStart, pushEnd);
  const normalizedPush = normalizeInlineYamlMapLine(existingLines[0] ?? "");
  if (normalizedPush.length > 1) {
    lines.splice(pushStart, existingLines.length, ...normalizedPush);
    existingLines = normalizedPush;
  }
  const generatedBranches = yamlBranches(generatedPush.block);
  if (generatedBranches === undefined) return lines;
  const existingBranches = yamlBranches(existingLines.join("\n"));
  if (existingBranches === undefined) {
    const indentation = " ".repeat(4);
    lines.splice(
      pushStart + 1,
      0,
      `${indentation}branches: [${generatedBranches.branches.join(", ")}]`,
    );
    return lines;
  }

  const branches = [
    ...existingBranches.branches,
    ...generatedBranches.branches.filter((branch) => !existingBranches.branches.includes(branch)),
  ];
  const mergedPush = [...existingLines];
  if (existingBranches.style === "flow") {
    mergedPush.splice(
      existingBranches.start,
      1,
      `${existingBranches.indentation}branches: [${branches.join(", ")}]${existingBranches.comment}`,
    );
  } else {
    mergedPush.splice(
      existingBranches.start,
      existingBranches.end - existingBranches.start,
      `${existingBranches.indentation}branches:`,
      ...branches.map((branch) => `${existingBranches.indentation}  - ${branch}`),
    );
  }
  lines.splice(pushStart, existingLines.length, ...mergedPush);
  return lines;
}

function mergeWorkflowSteps(
  lines: string[],
  jobsSection: YamlSection,
  existingJob: YamlSection,
  generatedJob: YamlSection,
): string[] {
  const jobStart = jobsSection.start + existingJob.start;
  const jobEnd = jobsSection.start + existingJob.end;
  let existingJobLines = lines.slice(jobStart, jobEnd);
  const generatedSteps = yamlSections(generatedJob.block, 4).find(
    (section) => section.name === "steps",
  );
  if (generatedSteps === undefined) return lines;

  let existingSteps = yamlSections(existingJobLines.join("\n"), 4).find(
    (section) => section.name === "steps",
  );
  if (existingSteps === undefined) {
    lines.splice(jobEnd, 0, ...generatedSteps.block.split("\n"), "");
    return lines;
  }

  const existingStepsLine = existingJobLines[existingSteps.start] ?? "";
  const stepsValueStart = inlineYamlColon(existingStepsLine);
  const rawStepsValue =
    stepsValueStart < 0 ? "" : existingStepsLine.slice(stepsValueStart + 1).trim();
  const stepsCommentStart = yamlCommentStart(rawStepsValue);
  const stepsValue =
    stepsCommentStart < 0 ? rawStepsValue : rawStepsValue.slice(0, stepsCommentStart).trim();
  if (stepsValue.length > 0 && (!stepsValue.startsWith("[") || !stepsValue.endsWith("]"))) {
    return lines;
  }
  if (stepsValue.startsWith("[") && stepsValue.endsWith("]")) {
    const indentation = existingStepsLine.match(/^\s*/)?.[0] ?? "";
    const comment =
      stepsCommentStart < 0 ? "" : ` ${rawStepsValue.slice(stepsCommentStart).trim()}`;
    const entries = splitInlineYamlEntries(stepsValue.slice(1, -1));
    lines.splice(
      jobStart + existingSteps.start,
      1,
      `${indentation}steps:${comment}`,
      ...entries.map((entry) => `${indentation}  - ${entry}`),
    );
    existingJobLines = lines.slice(jobStart, jobEnd + entries.length);
    existingSteps = yamlSections(existingJobLines.join("\n"), 4).find(
      (section) => section.name === "steps",
    );
  }
  if (existingSteps === undefined) return lines;

  const existingIdentities = new Set(
    existingJobLines
      .map((line) => yamlStepIdentity(line))
      .filter((identity) => identity !== undefined),
  );
  const generatedStepLines = generatedSteps.block.split("\n");
  const missingSteps: string[] = [];
  for (let index = 1; index < generatedStepLines.length; index += 1) {
    const line = generatedStepLines[index] ?? "";
    if (!/^\s{6}- /.test(line)) continue;
    const identity = yamlStepIdentity(line);
    if (identity !== undefined && existingIdentities.has(identity)) continue;
    const nextStep = generatedStepLines.findIndex(
      (candidate, candidateIndex) => candidateIndex > index && /^\s{6}- /.test(candidate),
    );
    const end = nextStep < 0 ? generatedStepLines.length : nextStep;
    missingSteps.push(...generatedStepLines.slice(index, end));
    index = end - 1;
  }
  if (missingSteps.length === 0) return lines;
  const insertion = jobsSection.start + existingJob.start + existingSteps.end;
  lines.splice(insertion, 0, ...missingSteps);
  return lines;
}

function yamlStepIdentity(line: string): string | undefined {
  const value = line.trim();
  if (!value.startsWith("- ")) return undefined;
  const item = value.slice(2).trim();
  if (item.startsWith("{") && item.endsWith("}")) {
    for (const key of ["uses", "run"]) {
      const entry = inlineYamlProperty(item, key);
      if (entry !== undefined) return `${key}: ${normalizeYamlScalar(entry)}`;
    }
    return undefined;
  }
  const separator = inlineYamlColon(item);
  if (separator < 0) return undefined;
  const key = normalizeYamlScalar(item.slice(0, separator));
  if (key !== "uses" && key !== "run") return undefined;
  return `${key}: ${normalizeYamlScalar(item.slice(separator + 1))}`;
}

function inlineYamlProperty(value: string, property: string): string | undefined {
  if (!value.startsWith("{") || !value.endsWith("}")) return undefined;
  for (const entry of splitInlineYamlEntries(value.slice(1, -1))) {
    const separator = inlineYamlColon(entry);
    if (separator < 0) continue;
    if (normalizeYamlScalar(entry.slice(0, separator)) === property) {
      return entry.slice(separator + 1).trim();
    }
  }
  return undefined;
}

function appendYamlBlock(lines: readonly string[], block: string): string[] {
  const result = [...lines];
  while (result.at(-1) === "") result.pop();
  result.push("", ...block.split("\n"), "");
  return result;
}

function mergeImports(
  module: Module,
  generatedImports: readonly ImportStatement[],
  artifact: string,
): Reconciliation {
  const existing = importStatements(module).flatMap(({ bindings }) => bindings);
  const declared = [...existing.map(({ local }) => local), ...declaredNames(module)];
  const provided = (wanted: ImportBinding): boolean =>
    existing.some(
      (binding) =>
        binding.source === wanted.source &&
        (wanted.imported !== "default" || (binding.imported === "default" && !binding.typeOnly)),
    );
  const missing = generatedImports.filter(({ bindings }) => !bindings.every(provided));
  const collides = ({ local, source }: ImportBinding): boolean =>
    existing.some((binding) => binding.local === local && binding.source !== source);
  const conflicts = [
    ...generatedImports.flatMap(({ bindings }) => bindings.filter(collides)),
    ...missing.flatMap(({ bindings }) => bindings.filter(({ local }) => declared.includes(local))),
  ].map(({ local }) => `${artifact}:import ${local}`);
  if (conflicts.length > 0) return conflicting(module.content, ...new Set(conflicts));
  if (missing.length === 0) return reconciled(module.content);

  const newLine = lineEnding(module.content);
  const start = /^#!.*\n/.exec(module.content)?.[0].length ?? 0;
  const added = missing.map(({ text }) => `${text};${newLine}`).join("");
  const separator = existing.length === 0 ? newLine : "";
  return reconciled(splice(module.content, start, added + separator));
}

function resolveImportedIdentifier(entry: string, generated: Module, merged: Module): string {
  const bindings = (module: Module): readonly ImportBinding[] =>
    importStatements(module).flatMap((statement) => statement.bindings);
  const wanted = bindings(generated).find(({ local }) => local === entry);
  return (
    bindings(merged).find(
      ({ imported, source, typeOnly }) =>
        !typeOnly && source === wanted?.source && imported === wanted.imported,
    )?.local ?? entry
  );
}

/** The entries of an array literal. Strings with the same value have the same key. */
function elementsOf(module: Module, node: Node | undefined): readonly Entry[] {
  return (arrayLiteral(node)?.elements ?? []).flatMap((element) => {
    if (element === null) return [];
    const text = textOf(module, element);
    const string = stringValue(element);
    return [{ text, key: string === undefined ? text : JSON.stringify(string) }];
  });
}

function mergeArrayProperty(
  content: string,
  locate: Locate,
  property: string,
  generatedEntries: readonly Entry[],
  conflictPath: string,
  /** Marks the entry that must stay behind every added one. */
  isLast: (module: Module, node: Node) => boolean = () => false,
): Reconciliation {
  const module = parseModule(content);
  const object = locate(module);
  if (object === undefined || generatedEntries.length === 0) return reconciled(content);
  const existing = namedMember(object, property);
  if (existing === undefined) {
    const entries = generatedEntries.map(({ text }) => text).join(", ");
    return reconciled(
      insertProperty(module, object, `${property}: [${entries}]`, { ownLine: true }),
    );
  }

  const array = arrayLiteral(existing.value);
  if (array === undefined) return conflicting(content, conflictPath);
  const keys = elementsOf(module, array).map(({ key }) => key);
  const additions = generatedEntries
    .filter(({ key }) => !keys.includes(key))
    .map(({ text }) => text);
  const last = array.elements.find((element) => element !== null && isLast(module, element));
  return reconciled(
    last && additions.length > 0
      ? insertBefore(module, array, last, additions)
      : appendMembers(module, array, additions),
  );
}

type Plugin = { readonly name: string; readonly specifier: string };

function mergePlugins(content: string, generatedPlugins: readonly Plugin[]): Reconciliation {
  const module = parseModule(content);
  const config = configObject(module);
  if (config === undefined || generatedPlugins.length === 0) return reconciled(content);

  const existing = namedMember(config, "jsPlugins");
  if (existing === undefined) {
    const entries = generatedPlugins.map(
      ({ name, specifier }) =>
        `  {\n    name: ${JSON.stringify(name)},\n    specifier: ${JSON.stringify(specifier)},\n  },\n`,
    );
    return reconciled(
      insertProperty(module, config, `jsPlugins: [\n${entries.join("")}]`, { ownLine: true }),
    );
  }

  const array = arrayLiteral(existing.value);
  if (array === undefined) return conflicting(content, "oxlint.config.ts.jsPlugins");

  const existingPlugins = pluginEntries(module);
  const conflicts = generatedPlugins
    .filter(({ name, specifier }) =>
      existingPlugins.some((plugin) => plugin.name === name && plugin.specifier !== specifier),
    )
    .map(({ name }) => `oxlint.config.ts.jsPlugins.${name}.specifier`);
  if (conflicts.length > 0) return conflicting(content, ...conflicts);

  const additions = generatedPlugins
    .filter(({ name }) => !existingPlugins.some((plugin) => plugin.name === name))
    .map(
      ({ name, specifier }) =>
        `{ name: ${JSON.stringify(name)}, specifier: ${JSON.stringify(specifier)} }`,
    );
  return reconciled(appendMembers(module, array, additions));
}

function pluginEntries(module: Module): readonly Plugin[] {
  const plugins = arrayLiteral(namedMember(configObject(module), "jsPlugins")?.value);
  return (plugins?.elements ?? []).flatMap((element) => {
    const plugin = objectLiteral(element);
    const name = stringValue(namedMember(plugin, "name")?.value);
    const specifier = stringValue(namedMember(plugin, "specifier")?.value) ?? "";
    return name === undefined ? [] : [{ name, specifier }];
  });
}

function uniqueJsonValues(values: readonly JsonValue[]): JsonValue[] {
  const result: JsonValue[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const serialized = JSON.stringify(value);
    if (seen.has(serialized)) continue;
    seen.add(serialized);
    result.push(value);
  }
  return result;
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
