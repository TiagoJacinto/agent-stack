import { parse } from "@babel/parser";
import type {
  ArrayExpression,
  CallExpression,
  ExportDefaultDeclaration,
  Node,
  ObjectExpression,
  Program,
} from "@babel/types";

/**
 * A parsed JavaScript or TypeScript module. The syntax tree only says where things are: every edit
 * is spliced into the text, which is never printed again from the tree.
 */
export type Module = {
  readonly content: string;
  readonly program: Program;
  /** Where each token that is not a comment starts and ends. */
  readonly tokens: readonly Range[];
};

type Range = { readonly start: number; readonly end: number };

export type ImportBinding = {
  readonly local: string;
  /** The exported name, `default`, or `*` for the whole module. */
  readonly imported: string;
  readonly source: string;
  readonly typeOnly: boolean;
};

export type ImportStatement = {
  readonly text: string;
  readonly bindings: readonly ImportBinding[];
};

/** Throws a `SyntaxError` that names the position when the text is not a valid module. */
export function parseModule(content: string): Module {
  const file = parse(content, {
    sourceType: "module",
    // Projects written before `with` replaced `assert` still have the old import attributes.
    plugins: ["typescript", "deprecatedImportAssert"],
    createParenthesizedExpressions: true,
    tokens: true,
  });
  const tokens = (file.tokens ?? []) as readonly (Range & { readonly type: unknown })[];
  return {
    content,
    program: file.program,
    tokens: tokens.filter(({ type }) => type !== "CommentBlock" && type !== "CommentLine"),
  };
}

export function textOf({ content }: Module, node: Node): string {
  return content.slice(startOf(node), endOf(node));
}

export function startOf(node: Node): number {
  return node.start ?? 0;
}

export function endOf(node: Node): number {
  return node.end ?? 0;
}

export function importStatements(module: Module): readonly ImportStatement[] {
  return module.program.body.flatMap((statement) => {
    if (statement.type !== "ImportDeclaration") return [];
    const bindings = statement.specifiers.map((specifier) => ({
      local: specifier.local.name,
      imported:
        specifier.type === "ImportSpecifier"
          ? nameOf(specifier.imported)
          : specifier.type === "ImportDefaultSpecifier"
            ? "default"
            : "*",
      source: statement.source.value,
      typeOnly:
        statement.importKind === "type" ||
        (specifier.type === "ImportSpecifier" && specifier.importKind === "type"),
    }));
    return [{ text: textOf(module, statement).replace(/;$/, ""), bindings }];
  });
}

/** The names that the module's own top-level statements declare, without its imports. */
export function declaredNames({ program }: Module): readonly string[] {
  return program.body.flatMap((statement) =>
    boundNames(
      (statement.type === "ExportNamedDeclaration" ||
        statement.type === "ExportDefaultDeclaration") &&
        statement.declaration
        ? statement.declaration
        : statement,
    ),
  );
}

/** The names of the functions and variables that the module exports. */
export function exportedValues({ program }: Module): readonly string[] {
  return program.body.flatMap((statement) => {
    if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") return [];
    const { declaration } = statement;
    return [
      ...(declaration ? boundNames(declaration) : []),
      ...statement.specifiers.flatMap((specifier) =>
        specifier.type === "ExportSpecifier" && specifier.exportKind !== "type"
          ? [nameOf(specifier.exported)]
          : [],
      ),
    ];
  });
}

/** The names that a declaration, or a pattern inside one, brings into scope. */
function boundNames(node: Node | null | undefined): readonly string[] {
  switch (node?.type) {
    case "Identifier":
      return [node.name];
    case "VariableDeclaration":
      return node.declarations.flatMap(({ id }) => boundNames(id));
    case "ObjectPattern":
      return node.properties.flatMap((property) =>
        boundNames(property.type === "RestElement" ? property : property.value),
      );
    case "ArrayPattern":
      return node.elements.flatMap(boundNames);
    case "AssignmentPattern":
      return boundNames(node.left);
    case "RestElement":
      return boundNames(node.argument);
    case "FunctionDeclaration":
    case "TSDeclareFunction":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSModuleDeclaration":
    case "TSImportEqualsDeclaration":
      return boundNames(node.id);
    default:
      return [];
  }
}

export function defaultExport({ program }: Module): ExportDefaultDeclaration | undefined {
  return program.body.find((statement) => statement.type === "ExportDefaultDeclaration");
}

/** The exported config's object literal, or nothing when it is not certain which one that is. */
export function configObject(module: Module): ObjectExpression | undefined {
  const exported = defaultExport(module)?.declaration;
  const expression = exported && withoutTypes(exported);
  if (expression?.type === "ObjectExpression") return expression;
  if (expression?.type === "ConditionalExpression" || expression?.type === "LogicalExpression") {
    return undefined;
  }

  const everywhere = definedConfigs(module.program);
  return definedConfigs(expression)[0] ?? (everywhere.length === 1 ? everywhere[0] : undefined);
}

function definedConfigs(root: unknown): readonly ObjectExpression[] {
  return defineConfigCalls(root).flatMap(({ arguments: [config] }) => {
    const literal = objectLiteral(config);
    return literal === undefined ? [] : [literal];
  });
}

export function defineConfigCalls(root: unknown): readonly CallExpression[] {
  return nodesIn(root).flatMap((node) =>
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "defineConfig"
      ? [node]
      : [],
  );
}

function nodesIn(value: unknown): readonly Node[] {
  if (Array.isArray(value)) return value.flatMap(nodesIn);
  if (value === null || typeof value !== "object" || !("type" in value)) return [];
  return [value as Node, ...Object.values(value).flatMap(nodesIn)];
}

export function objectLiteral(node: Node | null | undefined): ObjectExpression | undefined {
  const value = node && withoutTypes(node);
  return value?.type === "ObjectExpression" ? value : undefined;
}

export function arrayLiteral(node: Node | null | undefined): ArrayExpression | undefined {
  const value = node && withoutTypes(node);
  return value?.type === "ArrayExpression" ? value : undefined;
}

/** The value itself, without the parentheses and type assertions around it. */
export function withoutTypes(node: Node): Node {
  return node.type === "ParenthesizedExpression" ||
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression"
    ? withoutTypes(node.expression)
    : node;
}

/** A member of an object literal. Without a key, it could supply any property. */
type ObjectMember = {
  readonly key?: string;
  /** Present only for a `key: value` member. */
  readonly value?: Node;
};

type PropertyLookup =
  | { readonly kind: "literal"; readonly value: Node }
  | { readonly kind: "absent" }
  | { readonly kind: "unknown" };

export function objectMembers(object: ObjectExpression | undefined): readonly ObjectMember[] {
  return (object?.properties ?? []).map((property) => {
    if (property.type === "SpreadElement" || property.computed) return {};
    const key = nameOf(property.key);
    return property.type === "ObjectProperty" && !property.shorthand
      ? { key, value: property.value }
      : { key };
  });
}

/** What an object literal says about a property: its value, nothing, or nothing reliable. */
export function lookupProperty(object: ObjectExpression, name: string): PropertyLookup {
  const last = objectMembers(object).findLast(({ key }) => key === undefined || key === name);
  if (last === undefined) return { kind: "absent" };
  return last.value === undefined ? { kind: "unknown" } : { kind: "literal", value: last.value };
}

export function namedMember(
  object: ObjectExpression | undefined,
  name: string,
): ObjectMember | undefined {
  return objectMembers(object).findLast(({ key }) => key === name);
}

export function stringValue(node: Node | null | undefined): string | undefined {
  const value = node && withoutTypes(node);
  if (value?.type === "StringLiteral") return value.value;
  return value?.type === "TemplateLiteral" && value.expressions.length === 0
    ? (value.quasis[0]?.value.cooked ?? undefined)
    : undefined;
}

function nameOf(node: Node): string {
  if (node.type === "Identifier") return node.name;
  return node.type === "StringLiteral" || node.type === "NumericLiteral" ? String(node.value) : "";
}

/**
 * Adds a property where it keeps sorted keys sorted, or at the end when they are not sorted. It
 * always goes after a spread, which could otherwise replace it.
 */
export function insertProperty(
  module: Module,
  object: ObjectExpression,
  property: string,
  { ownLine = false }: { readonly ownLine?: boolean } = {},
): string {
  const keys = objectMembers(object).map(({ key }) => key);
  const added = property.slice(0, property.indexOf(":"));
  const afterSpread = keys.lastIndexOf(undefined) + 1;
  const sortable = keys.slice(afterSpread).map(String);
  const sorted = sortable.every((key, index) => index === 0 || (sortable[index - 1] ?? "") <= key);
  const position = sorted ? sortable.findIndex((key) => key > added) : -1;
  const next = position < 0 ? undefined : object.properties[afterSpread + position];
  return next === undefined
    ? appendMembers(module, object, [property], { ownLines: ownLine })
    : insertBefore(module, object, next, [property]);
}

/** Adds members in front of another one, on lines of their own when nothing else is on that line. */
export function insertBefore(
  { content, tokens }: Module,
  literal: ObjectExpression | ArrayExpression,
  next: Node,
  members: readonly string[],
): string {
  // The opening bracket, or the comma after the member before.
  const position = tokens.findLast(({ end }) => end <= startOf(next))?.end ?? startOf(next);
  const newLine = `${lineEnding(content)}${indentationAt(content, startOf(literal))}  `;
  const texts = members.map((member) => `${member.replaceAll("\n", newLine)},`);
  const lineRest = /^(?:[^\S\r\n]|\/\*(?:(?!\*\/)[^\r\n])*\*\/)*(?:\/\/[^\r\n]*)?(?=\r?\n)/.exec(
    content.slice(position),
  )?.[0];
  if (lineRest !== undefined) {
    const lines = texts.map((text) => newLine + text).join("");
    return splice(content, position + lineRest.length, lines);
  }

  const opensArray = literal.type === "ArrayExpression" && position === startOf(literal) + 1;
  const before = opensArray ? "" : " ";
  const after = /\s/.test(content[position] ?? "") ? "" : " ";
  return splice(content, position, `${before}${texts.join(" ")}${after}`);
}

/**
 * Adds members at the end of an array or object literal. Existing text is never rewritten: a comma
 * goes right after the last code, and new lines go after any comment that follows it.
 */
export function appendMembers(
  { content, tokens }: Module,
  literal: ObjectExpression | ArrayExpression,
  members: readonly string[],
  { ownLines = false }: { readonly ownLines?: boolean } = {},
): string {
  if (members.length === 0) return content;
  const open = startOf(literal);
  const close = endOf(literal) - 1;
  const codeEnd = tokens.findLast(({ end }) => end <= close)?.end ?? open + 1;
  const empty = codeEnd === open + 1;
  const endsWithComma = content[codeEnd - 1] === ",";

  if (!ownLines && !content.slice(open, close).includes("\n")) {
    const text = members.join(", ");
    const padding = content[open] === "{" ? " " : "";
    const inserted = empty
      ? `${padding}${text}${content[codeEnd] === " " ? "" : padding}`
      : endsWithComma
        ? ` ${text},`
        : `, ${text}`;
    return splice(content, codeEnd, inserted);
  }

  const newLine = lineEnding(content) + indentationAt(content, open);
  const bodyEnd = open + content.slice(open, close).trimEnd().length;
  return [
    content.slice(0, codeEnd),
    empty || endsWithComma ? "" : ",",
    content.slice(codeEnd, bodyEnd),
    ...members.map((member) => `${newLine}  ${member.replaceAll("\n", `${newLine}  `)},`),
    newLine,
    content.slice(close),
  ].join("");
}

export function splice(content: string, position: number, inserted: string): string {
  return content.slice(0, position) + inserted + content.slice(position);
}

export function lineEnding(content: string): string {
  return content.includes("\r\n") ? "\r\n" : "\n";
}

function indentationAt(content: string, index: number): string {
  const line = content.slice(content.lastIndexOf("\n", index) + 1, index);
  return /^[^\S\r\n]*/.exec(line)?.[0] ?? "";
}
