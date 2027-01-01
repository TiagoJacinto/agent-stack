/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn tree-select.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/tree-select.tsx)
 * and adapted into a checkbox tree. See ./LICENSE.
 */
import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";

import { useTheme } from "./theme.js";

export interface TreeSelectNode<T = string> {
  value: T;
  label: string;
  children?: TreeSelectNode<T>[];
  disabled?: boolean;
  checked?: boolean;
  locked?: boolean;
  reason?: string;
  origin?: string;
}

export interface TreeSelectProps<T = string> {
  nodes: TreeSelectNode<T>[];
  value?: T;
  onChange?: (value: T) => void;
  onSubmit?: (value: T) => void;
  onToggle?: (value: T) => void;
  onCursor?: (value: T, index: number) => void;
  label?: string;
  expandedByDefault?: boolean;
  focused?: boolean;
  height?: number;
  width?: number;
  cursor?: number;
  expanded?: Set<string>;
  onExpanded?: (expanded: Set<string>) => void;
  onCursorIndex?: (index: number) => void;
  windowed?: boolean;
}

interface FlatNode<T> {
  node: TreeSelectNode<T>;
  depth: number;
  path: string;
  hasChildren: boolean;
}

export const flattenTree = <T,>(
  nodes: TreeSelectNode<T>[],
  depth: number,
  expanded: Set<string>,
  pathPrefix: string,
  expandedByDefault: boolean,
): FlatNode<T>[] => {
  const result: FlatNode<T>[] = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node === undefined) continue;
    const path = `${pathPrefix}/${i}`;
    const hasChildren = !!(node.children && node.children.length > 0);
    result.push({ depth, hasChildren, node, path });
    if (hasChildren) {
      const isExpanded =
        expanded.has(path) || (expandedByDefault && !expanded.has(`${path}:collapsed`));
      if (isExpanded) {
        result.push(
          ...flattenTree(node.children ?? [], depth + 1, expanded, path, expandedByDefault),
        );
      }
    }
  }

  return result;
};

const getNodeColor = (
  disabled: boolean | undefined,
  isCursor: boolean,
  isSelected: boolean,
  theme: ReturnType<typeof useTheme>,
): string => {
  if (disabled) {
    return theme.colors.mutedForeground;
  }
  if (isCursor) {
    return theme.colors.primary;
  }
  if (isSelected) {
    return theme.colors.accent;
  }
  return theme.colors.foreground;
};

export const TreeSelect = <T = string>({
  nodes,
  value: controlledValue,
  onChange,
  onSubmit,
  onToggle,
  onCursor,
  label,
  expandedByDefault = true,
  focused = true,
  height,
  width,
  cursor: controlledCursor,
  expanded: controlledExpanded,
  onExpanded,
  onCursorIndex,
  windowed = true,
}: TreeSelectProps<T>) => {
  const theme = useTheme();
  const [internalExpanded, setInternalExpanded] = useState<Set<string>>(new Set());
  const [internalCursor, setInternalCursor] = useState(0);
  const [internalValue, setInternalValue] = useState<T | undefined>();
  const expanded = controlledExpanded ?? internalExpanded;
  const cursor = controlledCursor ?? internalCursor;
  const setCursor = (update: number | ((current: number) => number)): void => {
    const next = typeof update === "function" ? update(cursor) : update;
    if (controlledCursor === undefined) setInternalCursor(next);
    onCursorIndex?.(next);
  };
  const setExpanded = (update: Set<string> | ((current: Set<string>) => Set<string>)): void => {
    const next = typeof update === "function" ? update(expanded) : update;
    if (controlledExpanded === undefined) setInternalExpanded(next);
    onExpanded?.(next);
  };

  const selected = controlledValue ?? internalValue;
  const flat = flattenTree(nodes, 0, expanded, "", expandedByDefault);
  const visibleCount = windowed ? (height ?? flat.length) : flat.length;
  const first = windowed
    ? Math.max(0, Math.min(cursor - visibleCount + 1, Math.max(0, flat.length - visibleCount)))
    : 0;
  const window = flat.slice(first, first + visibleCount);

  useEffect(() => {
    const item = flat[cursor];
    if (item !== undefined) onCursor?.(item.node.value, cursor);
    // The parent callback is recreated each render; cursor and nodes are the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor, nodes, expanded]);

  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "up") {
      setCursor((c) => Math.max(0, c - 1));
    } else if (key.name === "down") {
      setCursor((c) => Math.min(flat.length - 1, c + 1));
    } else if (key.name === "left") {
      const item = flat[cursor];
      if (item && item.hasChildren) {
        const isExpanded =
          expanded.has(item.path) || (expandedByDefault && !expanded.has(`${item.path}:collapsed`));
        if (isExpanded) {
          setExpanded((prev) => {
            const next = new Set(prev);
            next.delete(item.path);
            if (expandedByDefault) {
              next.add(`${item.path}:collapsed`);
            }
            return next;
          });
        }
      }
    } else if (key.name === "right") {
      const item = flat[cursor];
      if (item && item.hasChildren) {
        setExpanded((prev) => {
          const next = new Set(prev);
          next.add(item.path);
          next.delete(`${item.path}:collapsed`);
          return next;
        });
      }
    } else if (key.name === "space" || key.name === " ") {
      const item = flat[cursor];
      if (item && !item.node.locked) {
        onToggle?.(item.node.value);
        onChange?.(item.node.value);
        setInternalValue(item.node.value);
      }
    } else if (key.name === "return") {
      const item = flat[cursor];
      if (item && !item.node.disabled) {
        onSubmit?.(item.node.value);
      }
    }
  });

  return (
    <box flexDirection="column">
      {label && (
        <text>
          <b>{label}</b>
        </text>
      )}
      {window.map((item, visibleIndex) => {
        const idx = first + visibleIndex;
        const isCursor = idx === cursor;
        const isSelected = selected !== undefined && item.node.value === selected;
        const isExpanded =
          item.hasChildren &&
          (expanded.has(item.path) ||
            (expandedByDefault && !expanded.has(`${item.path}:collapsed`)));
        const prefix = "  ".repeat(item.depth);
        const branch = item.hasChildren ? (isExpanded ? "▼ " : "▶ ") : "  ";
        const mark = item.node.checked ? "[✓]" : "[ ]";
        const reasons = item.node.reason?.split(", ") ?? [];
        const lockText = (reason: string): string =>
          item.node.locked ? ` [locked${reason ? `: ${reason}` : ""}]` : "";
        const fullLock = lockText(item.node.reason ?? "");
        const origin = item.node.origin === undefined ? "" : `  ${item.node.origin}`;
        const color = getNodeColor(
          item.node.disabled || item.node.locked,
          isCursor,
          isSelected,
          theme,
        );
        const name = `${focused && isCursor ? "›" : " "} ${prefix}${branch}${mark} ${item.node.label}`;
        const lock =
          width !== undefined &&
          name.length + origin.length + fullLock.length > width &&
          reasons.length > 1
            ? lockText(`${reasons[0]} and ${reasons.length - 1} more`)
            : fullLock;
        const originColumn = Math.max(
          name.length,
          Math.min((width ?? 48) - 20, (width ?? 48) - origin.length - lock.length),
        );
        const content = truncateRow(
          `${origin ? name.padEnd(originColumn) : name}${origin}${lock}`,
          width,
        );
        return (
          <box
            key={`${item.path}-${idx}`}
            height={1}
            flexShrink={0}
            onMouseDown={() => {
              setCursor(idx);
              if (!item.node.locked) onToggle?.(item.node.value);
            }}
          >
            <text
              fg={item.node.disabled ? "#666" : color}
              {...(isCursor ? { bg: theme.colors.selection } : {})}
            >
              {isCursor || isSelected ? <b>{content}</b> : content}
            </text>
          </box>
        );
      })}
    </box>
  );
};

function truncateRow(content: string, width: number | undefined): string {
  if (width === undefined || content.length <= width) return content;
  if (width <= 1) return content.slice(0, width);
  return `${content.slice(0, width - 1)}…`;
}
