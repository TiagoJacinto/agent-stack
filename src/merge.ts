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

  if (relativePath === "package.json") {
    return reconciled(mergePackageJson(existingContent, generatedContent));
  }
  if (relativePath === "tsconfig.json" || relativePath === "tsconfig.build.json") {
    return mergeJsonFile(relativePath, existingContent, generatedContent);
  }
  if (relativePath === ".agent-stack/manifest.json") {
    return reconciled(mergeManifest(existingContent, generatedContent));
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
  if (relativePath === "oxlint.config.ts") {
    return mergeOxlintConfig(existingContent, generatedContent);
  }
  if (relativePath === "eslint.config.mjs") {
    return mergeEslintConfig(existingContent, generatedContent);
  }
  if (relativePath === "vitest.config.ts") {
    return mergeVitestConfig(existingContent, generatedContent);
  }
  if (relativePath === "stryker.config.mjs") {
    return mergeObjectConfig(existingContent, generatedContent);
  }
  if (relativePath === ".github/workflows/ci.yml") {
    return reconciled(mergeWorkflow(existingContent, generatedContent));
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

function exportsMatchError(content: string): boolean {
  const code = maskCode(content);
  return (
    /\bexport\s+(?:(?:async\s+)?function\s+|(?:const|let|var)\s+)matchError\b/.test(code) ||
    /\bexport\s*\{(?:[^}]*[\s,])?matchError\s*[,}]/.test(code)
  );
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

function mergePackageJson(existingContent: string, generatedContent: string): string {
  const existing = parseJsonObject("package.json", existingContent);
  const generated = parseJsonObject("package.json", generatedContent);
  const merged: JsonObject = { ...generated, ...existing };

  for (const key of ["scripts", "dependencies", "devDependencies"]) {
    merged[key] = mergePreservingExistingValue(generated[key], existing[key]);
  }

  const scripts = isJsonObject(merged.scripts) ? merged.scripts : undefined;
  const existingScripts = isJsonObject(existing.scripts) ? existing.scripts : undefined;
  if (scripts?.test === "vitest run" && existingScripts?.test === undefined) {
    scripts.test = "vitest run --passWithNoTests";
  }

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function mergeManifest(existingContent: string, generatedContent: string): string {
  const existing = parseJsonObject(".agent-stack/manifest.json", existingContent);
  const generated = parseJsonObject(".agent-stack/manifest.json", generatedContent);
  const merged: JsonObject = { ...generated, ...existing };
  merged.features = uniqueJsonValues([
    ...asJsonArray(generated.features),
    ...asJsonArray(existing.features),
  ]);

  if (isJsonObject(generated.selection) && isJsonObject(existing.selection)) {
    const selection: JsonObject = { ...generated.selection, ...existing.selection };
    selection.resolved = uniqueJsonValues([
      ...asJsonArray(generated.selection.resolved),
      ...asJsonArray(existing.selection.resolved),
    ]);
    merged.selection = selection;
  }

  if (existing.preset === undefined && generated.preset !== undefined) {
    merged.preset = generated.preset;
  }

  // The generated rating record already includes what the existing one keeps.
  for (const key of ["ratings", "suggestions"]) {
    const value = generated[key];
    if (value !== undefined) merged[key] = value;
  }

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
 * missing final newline are not edits, and are kept. The new text takes the place of one old copy,
 * the managed block's if it has one, and other copies are removed.
 */
export function replaceSection(content: string, previous: string, next: string): string {
  if (previous === "" || previous === next) return content;
  if (!content.endsWith("\n")) {
    return replaceSection(`${content}\n`, previous, next).replace(/\r?\n$/, "");
  }
  const anyEnding = escapeRegExp(previous).replaceAll("\n", "\\r?\\n");
  const unedited = new RegExp(`${anyEnding}(?=$|\\r?\\n|<!--)`, "g");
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

function mergeOxlintConfig(existingContent: string, generatedContent: string): Reconciliation {
  const conflict = (conflicts: readonly string[]): Reconciliation => ({
    content: existingContent,
    changed: false,
    conflicts,
  });
  const usesDefineConfig = /\bdefineConfig\s*\(/.test(maskCode(existingContent));
  const imports = mergeImports(
    existingContent,
    importStatements(generatedContent).filter(
      ({ source }) => usesDefineConfig || source !== "oxlint",
    ),
    "oxlint.config.ts",
  );
  if (imports.conflicts.length > 0) return conflict(imports.conflicts);
  let merged = imports.content;
  if (configObjectOpen(merged) < 0) return conflict(["oxlint.config.ts"]);

  const generatedExtends = arrayEntries(generatedContent, "extends").map((entry) =>
    resolveImportedIdentifier(entry, generatedContent, merged),
  );
  if (generatedExtends.length > 0) {
    const result = mergeArrayProperty(
      merged,
      "extends",
      generatedExtends,
      configObjectOpen(merged),
      "oxlint.config.ts.extends",
    );
    if (result.conflicts.length > 0) return conflict(result.conflicts);
    merged = result.content;
  }

  const generatedPlugins = pluginEntries(generatedContent);
  if (generatedPlugins.length > 0) {
    const plugins = mergePlugins(merged, generatedPlugins);
    if (plugins.conflicts.length > 0) return conflict(plugins.conflicts);
    merged = plugins.content;
  }

  const generatedIgnorePatterns = propertyLine(generatedContent, "ignorePatterns");
  if (generatedIgnorePatterns !== undefined && !hasProperty(merged, "ignorePatterns")) {
    merged = insertConfigProperty(merged, generatedIgnorePatterns);
  }

  if (propertyObjectOpen(generatedContent, "options") !== undefined) {
    const typeAware = mergeTypeAware(merged);
    if (typeAware.conflicts.length > 0) return conflict(typeAware.conflicts);
    merged = typeAware.content;
  }
  return reconciled(merged);
}

function mergeTypeAware(content: string): Reconciliation {
  const conflict = (path: string): Reconciliation => ({
    content,
    changed: false,
    conflicts: [`oxlint.config.ts.${path}`],
  });
  const options = lookupProperty(content, configObjectOpen(content), "options");
  if (options.kind === "unknown") return conflict("options");
  if (options.kind === "absent") {
    return reconciled(insertConfigProperty(content, "options: { typeAware: true }"));
  }

  const objectOpen = literalOpen(content, options.location, "{");
  if (objectOpen === undefined) return conflict("options");

  const typeAware = lookupProperty(content, objectOpen, "typeAware");
  if (typeAware.kind === "absent") {
    return reconciled(appendMembers(content, objectOpen, ["typeAware: true"]));
  }
  return typeAware.kind === "literal" && typeAware.location.value === "true"
    ? { content, changed: false, conflicts: [] }
    : conflict("options.typeAware");
}

/** Gives an existing Stryker config a failing score, or says why that cannot be done safely. */
function mergeThresholds(content: string): Reconciliation {
  const conflict = (path: string): Reconciliation => ({
    content,
    changed: false,
    conflicts: [`stryker.config.mjs.${path}`],
  });
  const unchanged: Reconciliation = { content, changed: false, conflicts: [] };
  const thresholds = lookupProperty(content, configObjectOpen(content), "thresholds");
  if (thresholds.kind === "unknown") return conflict("thresholds");
  // The whole generated line, `break` included, is added with the other missing properties.
  if (thresholds.kind === "absent") return unchanged;

  const objectOpen = literalOpen(content, thresholds.location, "{");
  if (objectOpen === undefined) return conflict("thresholds");

  const minimum = lookupProperty(content, objectOpen, "break");
  if (minimum.kind === "absent") {
    return reconciled(prependProperty(content, objectOpen, "break: 60"));
  }
  return minimum.kind === "literal" && Number(minimum.location.value) >= 60
    ? unchanged
    : conflict("thresholds.break");
}

function mergeEslintConfig(existingContent: string, generatedContent: string): Reconciliation {
  const generatedImports = importStatements(generatedContent);
  if (generatedImports.length === 0)
    return { content: existingContent, changed: false, conflicts: [] };

  const imports = mergeImports(existingContent, generatedImports, "eslint.config.mjs");
  if (imports.conflicts.length > 0) {
    return { content: existingContent, changed: false, conflicts: imports.conflicts };
  }
  const merged = imports.content;

  const exportExpression = defaultExportExpression(merged);
  if (exportExpression === undefined) {
    return {
      content: existingContent,
      changed: false,
      conflicts: ["eslint.config.mjs:export default"],
    };
  }

  const expression = exportExpression.expression;
  const coreLocals = importStatements(merged)
    .flatMap(({ bindings }) => bindings)
    .filter((binding) => binding.source === "ultracite/eslint/core")
    .map((binding) => binding.local);
  if (
    coreLocals.some(
      (local) =>
        expression.trim() === local ||
        (expression.startsWith("[") && arrayItems(expression, 0).includes(local)),
    )
  ) {
    return reconciled(merged);
  }
  const coreLocal = coreLocals[0] ?? "core";
  if (expression.startsWith("[")) {
    return reconciled(appendMembers(merged, exportExpression.start, [coreLocal]));
  }
  return reconciled(
    merged.slice(0, exportExpression.start) +
      `[${expression}, ${coreLocal}]` +
      merged.slice(exportExpression.end),
  );
}

function mergeVitestConfig(existingContent: string, generatedContent: string): Reconciliation {
  const imports = mergeImports(
    existingContent,
    importStatements(generatedContent),
    "vitest.config.ts",
  );
  if (imports.conflicts.length > 0) {
    return { content: existingContent, changed: false, conflicts: imports.conflicts };
  }
  let merged = imports.content;
  const generatedInclude = arrayEntries(generatedContent, "include");
  if (generatedInclude.length > 0) {
    const testProperty = topLevelProperty(merged, configObjectOpen(merged), "test");
    const testObject = propertyObjectOpen(merged, "test");
    if (testObject === undefined && testProperty !== undefined) {
      return { content: existingContent, changed: false, conflicts: ["vitest.config.ts:test"] };
    }
    if (testObject === undefined) {
      merged = insertConfigProperty(
        merged,
        `test: {\n  include: [${generatedInclude.join(", ")}]\n}`,
      );
    }
    const resolvedTestObject = propertyObjectOpen(merged, "test");
    if (resolvedTestObject === undefined) {
      return { content: existingContent, changed: false, conflicts: ["vitest.config.ts:test"] };
    }
    const result = mergeArrayProperty(
      merged,
      "include",
      generatedInclude,
      resolvedTestObject,
      "vitest.config.ts:test.include",
    );
    if (result.conflicts.length > 0) {
      return { content: existingContent, changed: false, conflicts: result.conflicts };
    }
    merged = result.content;
  }
  return reconciled(merged);
}

function mergeObjectConfig(existingContent: string, generatedContent: string): Reconciliation {
  const imports = mergeImports(
    existingContent,
    importStatements(generatedContent),
    "stryker.config.mjs",
  );
  if (imports.conflicts.length > 0) {
    return { content: existingContent, changed: false, conflicts: imports.conflicts };
  }
  let merged = imports.content;
  if (configObjectOpen(merged) < 0) {
    return {
      content: existingContent,
      changed: false,
      conflicts: ["stryker.config.mjs:export default"],
    };
  }
  const conflicts: string[] = [];
  for (const property of ["plugins", "reporters", "mutate"]) {
    const entries = arrayEntries(generatedContent, property);
    if (entries.length > 0) {
      const result = mergeArrayProperty(
        merged,
        property,
        entries,
        configObjectOpen(merged),
        `stryker.config.mjs.${property}`,
      );
      conflicts.push(...result.conflicts);
      merged = result.content;
    }
  }
  if (topLevelProperty(generatedContent, configObjectOpen(generatedContent), "thresholds")) {
    const thresholds = mergeThresholds(merged);
    conflicts.push(...thresholds.conflicts);
    merged = thresholds.content;
  }
  for (const line of generatedContent.split("\n")) {
    const match = /^\s{2}([A-Za-z][\w]*):\s*(.+),?$/.exec(line);
    if (match !== null && !hasProperty(merged, match[1] ?? "")) {
      merged = insertConfigProperty(merged, line);
    }
  }
  if (conflicts.length > 0) {
    return { content: existingContent, changed: false, conflicts };
  }
  return reconciled(merged);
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

type ImportBinding = {
  readonly local: string;
  /** The exported name, `default`, or `*` for the whole module. */
  readonly imported: string;
  readonly source: string;
  readonly typeOnly: boolean;
};

type ImportStatement = {
  readonly text: string;
  readonly source: string;
  readonly bindings: readonly ImportBinding[];
};

/** Whether the module declares `name` itself, so that importing it would declare it twice. */
function declaresName(content: string, name: string): boolean {
  const code = maskCode(content);
  const topLevel = maskNested(code);
  const identifier = `${escapeRegExp(name)}(?![\\w$])`;
  return (
    new RegExp(
      `\\b(?:function\\s*\\*\\s*|(?:function|class|enum|interface|type|namespace)\\s+)${identifier}`,
    ).test(topLevel) ||
    [...topLevel.matchAll(/(?<![\w$.])(?:const|let|var)(?![\w$])/g)].some((keyword) => {
      const start = keyword.index + keyword[0].length;
      const length = topLevel
        .slice(start)
        .search(/;|\n\s*(?:const|let|var|function|class|import|export)(?![\w$])/);
      return boundNames(code.slice(start, length < 0 ? undefined : start + length)).includes(name);
    })
  );
}

/** The names that comma-separated declarators, or the members of a pattern, bring into scope. */
function boundNames(code: string, insideObject = false): readonly string[] {
  return members(code, 0, code.length).flatMap(({ start, end }) => {
    const member = code.slice(start, end).replace(/^\.\.\.\s*/, "");
    const defaultStart = maskNested(member).indexOf("=");
    const binding = defaultStart < 0 ? member : member.slice(0, defaultStart);
    const keyEnd = insideObject ? maskNested(binding).indexOf(":") : -1;
    const target = binding.slice(keyEnd + 1).trimStart();
    if (target.startsWith("{") || target.startsWith("[")) {
      return boundNames(target.slice(1, closingIndex(target, 0)), target.startsWith("{"));
    }
    const name = /^[A-Za-z_$][\w$]*(?=\s*(?:[:!]|$)|[^\S\n]*\n)/.exec(target)?.[0];
    return name === undefined ? [] : [name];
  });
}

function mergeImports(
  existingContent: string,
  generatedImports: readonly ImportStatement[],
  artifact: string,
): { readonly content: string; readonly conflicts: readonly string[] } {
  const existing = importStatements(existingContent).flatMap(({ bindings }) => bindings);
  const provided = (wanted: ImportBinding): boolean =>
    existing.some(
      (binding) =>
        binding.source === wanted.source &&
        (wanted.imported !== "default" || (binding.imported === "default" && !binding.typeOnly)),
    );
  const missing = generatedImports.filter(({ bindings }) => !bindings.every(provided));
  const collides = ({ local, source }: ImportBinding): boolean =>
    existing.some((binding) => binding.local === local && binding.source !== source);
  const redeclares = ({ local }: ImportBinding): boolean =>
    existing.some((binding) => binding.local === local) || declaresName(existingContent, local);
  const conflicts = [
    ...generatedImports.flatMap(({ bindings }) => bindings.filter(collides)),
    ...missing.flatMap(({ bindings }) => bindings.filter(redeclares)),
  ].map(({ local }) => `${artifact}:import ${local}`);
  if (conflicts.length > 0) {
    return { content: existingContent, conflicts: [...new Set(conflicts)] };
  }

  const start = /^#!.*\n/.exec(existingContent)?.[0].length ?? 0;
  const added = missing.map(({ text }) => `${text};${lineEnding(existingContent)}`).join("");
  return {
    content: existingContent.slice(0, start) + added + existingContent.slice(start),
    conflicts: [],
  };
}

function importStatements(content: string): readonly ImportStatement[] {
  const statement =
    /(?<![\w$.])import(?![\w$]|\s*\.)(?:([^{"';(]*(?:\{[^}]*\})?[^{"';(]*?)(?<![\w$])from)?\s*(["'])[^"']*\2/g;
  return [...maskCode(content).matchAll(statement)].map((match) => {
    const text = content.slice(match.index, match.index + match[0].length);
    const source = text.slice(match[0].lastIndexOf(match[2] ?? "", match[0].length - 2) + 1, -1);
    return { text, source, bindings: importBindings(match[1] ?? "", source) };
  });
}

function importBindings(importClause: string, source: string): readonly ImportBinding[] {
  const typeOnlyClause = /^\s*type\s+(?=[\w$*{])/.exec(importClause)?.[0];
  const clause = importClause.slice(typeOnlyClause?.length ?? 0);
  const entriesOf = (text: string): readonly string[] =>
    text
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  const entries = [
    ...entriesOf(clause.replace(/\{[^}]*\}/, "")).map((entry) =>
      entry.startsWith("*") ? entry : `default as ${entry}`,
    ),
    ...entriesOf(/\{([^}]*)\}/.exec(clause)?.[1] ?? ""),
  ];
  return entries.map((entry) => {
    const typeOnlyEntry = /^type\s+(?!as\s)/.exec(entry)?.[0];
    const [imported = "", local = imported] = entry
      .slice(typeOnlyEntry?.length ?? 0)
      .split(/\s*\bas\s+/);
    const typeOnly = typeOnlyClause !== undefined || typeOnlyEntry !== undefined;
    return { local, imported, source, typeOnly };
  });
}

function resolveImportedIdentifier(
  entry: string,
  generatedContent: string,
  mergedContent: string,
): string {
  const bindings = (content: string): readonly ImportBinding[] =>
    importStatements(content).flatMap((statement) => statement.bindings);
  const generated = bindings(generatedContent).find(({ local }) => local === entry);
  return (
    bindings(mergedContent).find(
      ({ imported, source, typeOnly }) =>
        !typeOnly && source === generated?.source && imported === generated.imported,
    )?.local ?? entry
  );
}

function arrayEntries(content: string, property: string): readonly string[] {
  const match = new RegExp(`${escapeRegExp(property)}\\s*:\\s*\\[([\\s\\S]*?)\\]`).exec(content);
  return match === null ? [] : arrayItems(`[${match[1] ?? ""}]`, 0);
}

function mergeArrayProperty(
  content: string,
  property: string,
  generatedEntries: readonly string[],
  objectOpen: number,
  conflictPath: string,
): { readonly content: string; readonly conflicts: readonly string[] } {
  if (objectOpen < 0) return { content, conflicts: [] };
  const existingMember = namedMember(content, objectOpen, property);
  if (existingMember === undefined) {
    const added = `${property}: [${generatedEntries.join(", ")}]`;
    return { content: appendMembers(content, objectOpen, [added], true), conflicts: [] };
  }

  const arrayOpen = existingMember.location && literalOpen(content, existingMember.location, "[");
  if (arrayOpen === undefined) return { content, conflicts: [conflictPath] };

  const existingEntries = arrayItems(content, arrayOpen).map(normalizeArrayEntry);
  const additions = generatedEntries.filter(
    (entry) => !existingEntries.includes(normalizeArrayEntry(entry)),
  );
  return { content: appendMembers(content, arrayOpen, additions), conflicts: [] };
}

type PropertyLocation = {
  readonly valueStart: number;
  readonly end: number;
  readonly value: string;
};

/** A member of an object literal. Without a key, it could supply any property. */
type ObjectMember = {
  readonly key?: string;
  /** Present only for a `key: value` member. */
  readonly location?: PropertyLocation;
};

type PropertyLookup =
  | { readonly kind: "literal"; readonly location: PropertyLocation }
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" };

/** What an object literal says about a property: its value, nothing, or nothing reliable. */
function lookupProperty(content: string, objectOpen: number, property: string): PropertyLookup {
  const last = objectMembers(content, objectOpen)
    .filter(({ key }) => key === undefined || key === property)
    .at(-1);
  if (last === undefined) return { kind: "absent" };
  return last.location === undefined
    ? { kind: "unknown" }
    : { kind: "literal", location: last.location };
}

function topLevelProperty(
  content: string,
  objectOpen: number,
  property: string,
): PropertyLocation | undefined {
  return namedMember(content, objectOpen, property)?.location;
}

function namedMember(
  content: string,
  objectOpen: number,
  property: string,
): ObjectMember | undefined {
  return objectMembers(content, objectOpen)
    .filter(({ key }) => key === property)
    .at(-1);
}

function objectMembers(content: string, objectOpen: number): readonly ObjectMember[] {
  if (objectOpen < 0) return [];
  const code = maskCode(content);
  return members(code, objectOpen + 1, closingIndex(code, objectOpen)).map((range) =>
    objectMember(content, code, range),
  );
}

function objectMember(content: string, code: string, { start, end }: Range): ObjectMember {
  const member = code.slice(start, end);
  const property = /^(?:(["'])[^"']*\1|[A-Za-z_$][\w$]*)(\s*:\s*)/.exec(member);
  if (property !== null) {
    const valueStart = start + property[0].length;
    const key = content.slice(start, valueStart - (property[2]?.length ?? 0));
    // An escape could spell any key.
    if (key.includes("\\")) return {};
    return {
      key: property[1] === undefined ? key : key.slice(1, -1),
      location: { valueStart, end, value: content.slice(valueStart, end) },
    };
  }

  // A shorthand or a method names its key; a spread or a computed key does not.
  const named = /^(?:(?:async|get|set)\s+)?\*?\s*([A-Za-z_$][\w$]*)\s*(?:\(|$)/.exec(member);
  return named?.[1] === undefined ? {} : { key: named[1] };
}

/** Where a value's own bracket opens, when the value is an array or object literal and no more. */
function literalOpen(
  content: string,
  { valueStart, end }: PropertyLocation,
  bracket: "{" | "[",
): number | undefined {
  const code = maskCode(content);
  if (code[valueStart] !== bracket) return undefined;
  const rest = code.slice(closingIndex(code, valueStart) + 1, end).trim();
  return rest.length === 0 || /^(?:as|satisfies)\s/.test(rest) ? valueStart : undefined;
}

function arrayItems(content: string, arrayOpen: number): readonly string[] {
  const code = maskCode(content);
  return members(code, arrayOpen + 1, closingIndex(code, arrayOpen)).map(({ start, end }) =>
    content.slice(start, end),
  );
}

type Range = { readonly start: number; readonly end: number };

/** The comma-separated parts between two brackets, without the comments around them. */
function members(code: string, start: number, end: number): readonly Range[] {
  const flat = maskNested(code.slice(start, end));
  const commas = [...flat.matchAll(/,/g)].map(({ index }) => start + index);
  return [...commas, start + flat.length].flatMap((partEnd, position) => {
    const partStart = position === 0 ? start : (commas[position - 1] ?? 0) + 1;
    const part = code.slice(partStart, partEnd);
    const memberStart = partStart + part.length - part.trimStart().length;
    const length = part.trim().length;
    return length === 0 ? [] : [{ start: memberStart, end: memberStart + length }];
  });
}

const regexLiteral =
  /\/(?<=(?:^|[=(:,[!&|?{};>]|\b(?:return|case|throw|else|typeof|void|delete|in|of))\s*\/)(?![*/])(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\[\r\n])+\/[a-z]*/;
const nonCode = new RegExp(
  [
    /^#!.*/,
    /\/\/[^\r\n]*/,
    /\/\*[\s\S]*?\*\//,
    /"(?:\\[\s\S]|[^"\\\r\n])*"/,
    /'(?:\\[\s\S]|[^'\\\r\n])*'/,
    /`(?:\\[\s\S]|\$\{[^}]*\}|\$(?!\{)|[^`\\$])*`/,
    regexLiteral,
  ]
    .map(({ source }) => source)
    .join("|"),
  "g",
);

/**
 * The same text with every comment blanked and every string and regex filled in, so that what is
 * left can be searched as code. Positions match the original, which every edit is made to.
 */
function maskCode(content: string): string {
  return content.replace(nonCode, (token) => {
    if (/^(?:#!|\/\/|\/\*)/.test(token)) return token.replace(/[^\r\n]/g, " ");
    const quote = /^["'`]/.exec(token)?.[0] ?? "_";
    return `${quote}${"_".repeat(token.length - 2)}${quote}`;
  });
}

/** Masked code with everything inside brackets blanked as well. */
function maskNested(code: string): string {
  let depth = 0;
  return code.replace(/[\s\S]/g, (character) => {
    if ("}])".includes(character)) depth -= 1;
    const visible = depth === 0;
    if ("{[(".includes(character)) depth += 1;
    return visible ? character : " ";
  });
}

/** Where the bracket at `open` closes, or -1 when the brackets do not pair up. */
function closingIndex(code: string, open: number): number {
  const closers: string[] = [];
  for (let index = open; index < code.length; index += 1) {
    const character = code[index] ?? "";
    const pair = "{}[]()".indexOf(character);
    if (pair >= 0 && pair % 2 === 0) closers.push("{}[]()"[pair + 1] ?? "");
    if (pair % 2 === 1 && closers.pop() !== character) return -1;
    if (closers.length === 0) return index;
  }
  return -1;
}

function normalizeArrayEntry(entry: string): string {
  const trimmed = entry.trim();
  const first = trimmed[0];
  const last = trimmed.at(-1);
  if (trimmed.length >= 2 && ((first === "'" && last === "'") || (first === '"' && last === '"'))) {
    return trimmed.slice(1, -1).replace(/\\([\\'"`])/g, "$1");
  }
  return trimmed;
}

function mergePlugins(
  content: string,
  generatedPlugins: readonly { readonly name: string; readonly specifier: string }[],
): Reconciliation {
  const existingProperty = topLevelProperty(content, configObjectOpen(content), "jsPlugins");
  if (existingProperty === undefined) {
    const properties = ["jsPlugins: ["];
    for (const plugin of generatedPlugins) {
      properties.push(
        "  {",
        `    name: ${JSON.stringify(plugin.name)},`,
        `    specifier: ${JSON.stringify(plugin.specifier)},`,
        "  },",
      );
    }
    properties.push("]");
    return reconciled(insertConfigProperty(content, properties.join("\n")));
  }

  const arrayOpen = literalOpen(content, existingProperty, "[");
  if (arrayOpen === undefined) return { content, changed: false, conflicts: [] };

  const existingPlugins = pluginEntries(content);
  const conflicts = generatedPlugins
    .map((plugin) => {
      const existing = existingPlugins.find(({ name }) => name === plugin.name);
      if (existing === undefined || existing.specifier === plugin.specifier) return undefined;
      return `oxlint.config.ts.jsPlugins.${plugin.name}.specifier`;
    })
    .filter((conflict): conflict is string => conflict !== undefined);
  if (conflicts.length > 0) return { content, changed: false, conflicts };

  const existingNames = existingPlugins.map(({ name }) => name);
  const missing = generatedPlugins.filter((plugin) => !existingNames.includes(plugin.name));
  if (missing.length === 0) return { content, changed: false, conflicts: [] };

  const additions = missing.map(
    (plugin) =>
      `{ name: ${JSON.stringify(plugin.name)}, specifier: ${JSON.stringify(plugin.specifier)} }`,
  );
  return reconciled(appendMembers(content, arrayOpen, additions));
}

function pluginEntries(content: string): { readonly name: string; readonly specifier: string }[] {
  const property = topLevelProperty(content, configObjectOpen(content), "jsPlugins");
  const arrayOpen = property && literalOpen(content, property, "[");
  if (arrayOpen === undefined) return [];

  const plugins: { name: string; specifier: string }[] = [];
  for (const entry of arrayItems(content, arrayOpen)) {
    const name = /\bname\s*:\s*(["'])([^"']+)\1/.exec(entry)?.[2];
    const specifier = /\bspecifier\s*:\s*(["'])([^"']+)\1/.exec(entry)?.[2] ?? "";
    if (name !== undefined) plugins.push({ name, specifier });
  }
  return plugins;
}

function propertyLine(content: string, property: string): string | undefined {
  return content
    .split("\n")
    .find((line) => new RegExp(`^\\s*${escapeRegExp(property)}\\s*:`).test(line));
}

function hasProperty(content: string, property: string): boolean {
  return namedMember(content, configObjectOpen(content), property) !== undefined;
}

/** Where the exported config's object literal opens, or -1 when that is not certain. */
function configObjectOpen(content: string): number {
  const code = maskCode(content);
  const exported = /(?<![\w$.])export\s+default(?![\w$])\s*(\{)?/.exec(code);
  const exportEnd = exported === null ? code.length : exported.index + exported[0].length;
  const readable = (open: number): number => (closingIndex(code, open) < 0 ? -1 : open);
  if (exported?.[1] !== undefined) return readable(exportEnd - 1);

  const calls = [...code.matchAll(/(?<![\w$])defineConfig\s*\(\s*\{/g)].map(
    ({ index, 0: call }) => index + call.length - 1,
  );
  const only = calls.length === 1 ? calls[0] : undefined;
  return readable(calls.find((open) => open > exportEnd) ?? only ?? code.length);
}

type DefaultExportExpression = {
  readonly start: number;
  readonly end: number;
  readonly expression: string;
};

function defaultExportExpression(content: string): DefaultExportExpression | undefined {
  const code = maskCode(content);
  const exported = /(?<![\w$.])export\s+default(?![\w$])\s*/.exec(code);
  if (exported === null) return undefined;
  const start = exported.index + exported[0].length;
  // A line that starts with a dot or a parenthesis continues the statement.
  const statement =
    /^(?:[^;\r\n]|[\r\n]+(?=\s*[.(]))*/.exec(maskNested(code.slice(start)))?.[0] ?? "";
  const end = /[{[]/.test(code[start] ?? "")
    ? closingIndex(code, start) + 1
    : start + statement.trimEnd().length;
  return end <= start ? undefined : { start, end, expression: content.slice(start, end) };
}

function insertConfigProperty(content: string, property: string): string {
  const objectOpen = configObjectOpen(content);
  return objectOpen < 0 ? content : appendMembers(content, objectOpen, [property], true);
}

/**
 * Adds members at the end of an array or object literal. Existing text is never rewritten: a comma
 * goes right after the last code, and new lines go after any comment that follows it.
 */
function appendMembers(
  content: string,
  open: number,
  added: readonly string[],
  ownLines = content.slice(open, closingIndex(maskCode(content), open)).includes("\n"),
): string {
  const code = maskCode(content);
  const close = closingIndex(code, open);
  if (close < 0 || added.length === 0) return content;
  const texts = added.map((member) => member.trim().replace(/,$/, ""));
  const codeEnd = open + code.slice(open, close).trimEnd().length;
  const empty = codeEnd === open + 1;
  const endsWithComma = code[codeEnd - 1] === ",";

  if (!ownLines) {
    const text = texts.join(", ");
    const padding = content[open] === "{" ? " " : "";
    const inserted = empty
      ? `${padding}${text}${content[codeEnd] === " " ? "" : padding}`
      : endsWithComma
        ? ` ${text},`
        : `, ${text}`;
    return content.slice(0, codeEnd) + inserted + content.slice(codeEnd);
  }

  const newLine = lineEnding(content) + indentationAt(content, open);
  const bodyEnd = open + content.slice(open, close).trimEnd().length;
  return [
    content.slice(0, codeEnd),
    empty || endsWithComma ? "" : ",",
    content.slice(codeEnd, bodyEnd),
    ...texts.map((text) => `${newLine}  ${text.replaceAll("\n", `${newLine}  `)},`),
    newLine,
    content.slice(close),
  ].join("");
}

/** Adds a property at the start of an object literal, keeping a one-line object on one line. */
function prependProperty(content: string, open: number, property: string): string {
  const code = maskCode(content);
  if (code.slice(open + 1, closingIndex(code, open)).trim().length === 0) {
    return appendMembers(content, open, [property]);
  }
  const lineRest = /^[^\S\r\n]*(?:\/\/[^\r\n]*)?(?=\r?\n)/.exec(content.slice(open + 1))?.[0];
  const position = open + 1 + (lineRest?.length ?? 0);
  const inserted =
    lineRest === undefined
      ? ` ${property},${/\s/.test(content[position] ?? "") ? "" : " "}`
      : `${lineEnding(content)}${indentationAt(content, open)}  ${property},`;
  return content.slice(0, position) + inserted + content.slice(position);
}

function lineEnding(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function indentationAt(content: string, index: number): string {
  const line = content.slice(content.lastIndexOf("\n", index) + 1, index);
  return /^[^\S\r\n]*/.exec(line)?.[0] ?? "";
}

function propertyObjectOpen(content: string, property: string): number | undefined {
  const location = topLevelProperty(content, configObjectOpen(content), property);
  return location === undefined ? undefined : literalOpen(content, location, "{");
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

function asJsonArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
