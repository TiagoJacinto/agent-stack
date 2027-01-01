/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn text-input.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/text-input.tsx)
 * and adapted so focus is controlled, the cursor starts at the end of a value,
 * and typed characters can come from the key sequence. See ./LICENSE.
 */
import { useKeyboard, usePaste } from "@opentui/react";
import { stripVTControlCharacters } from "node:util";

import { useTheme } from "./theme.js";

export interface TextInputProps {
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  focused?: boolean;
  width?: number;
  cursor: number;
  onCursorChange: (cursor: number) => void;
}

const typedCharacter = (key: {
  readonly name: string;
  readonly sequence: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
}): string | undefined => {
  if (key.ctrl || key.meta) return undefined;
  if (key.sequence.length === 1 && key.sequence >= " " && key.sequence !== "\x7f") {
    return key.sequence;
  }
  if (key.name.length === 1) return key.name;
  return undefined;
};

export const TextInput = ({
  value = "",
  onChange,
  placeholder = "",
  focused = true,
  width = 40,
  cursor,
  onCursorChange,
}: TextInputProps) => {
  const theme = useTheme();
  const cursorOffset = Math.min(cursor, value.length);

  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "left") {
      onCursorChange(Math.max(0, cursorOffset - 1));
      return;
    }
    if (key.name === "right") {
      onCursorChange(Math.min(value.length, cursorOffset + 1));
      return;
    }
    if (key.name === "backspace" || key.name === "delete") {
      if (cursorOffset === 0) return;
      const next = value.slice(0, cursorOffset - 1) + value.slice(cursorOffset);
      onCursorChange(cursorOffset - 1);
      onChange?.(next);
      return;
    }
    const typed = typedCharacter(key);
    if (typed === undefined) return;
    const next = value.slice(0, cursorOffset) + typed + value.slice(cursorOffset);
    onCursorChange(cursorOffset + typed.length);
    onChange?.(next);
  });

  usePaste((event) => {
    if (!focused) return;
    const pasted = Array.from(stripVTControlCharacters(new TextDecoder().decode(event.bytes)))
      .filter((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code >= 32 && (code < 127 || code >= 160);
      })
      .join("");
    if (pasted.length === 0) return;
    const next = value.slice(0, cursorOffset) + pasted + value.slice(cursorOffset);
    onCursorChange(cursorOffset + pasted.length);
    onChange?.(next);
  });

  const display = value.length === 0 ? placeholder : value;
  const characters = Array.from(display);
  const cursorColumn = Array.from(value.slice(0, cursorOffset)).length;
  const position = focused ? cursorColumn : Math.max(0, characters.length - 1);
  const start = position >= width ? position - width + 2 : 0;
  const prefix = start > 0 ? "…" : "";
  const visible = characters.slice(start, start + width - prefix.length);
  const visibleCursor = cursorColumn - start;
  const before = prefix + visible.slice(0, visibleCursor).join("");
  const cursorChar = visible[visibleCursor] ?? "█";
  const after = visible.slice(visibleCursor + 1).join("");
  const shown = prefix + visible.join("");

  return (
    <text fg={focused ? theme.colors.primary : theme.colors.foreground}>
      {focused ? before : shown}
      {focused ? <b>{cursorChar}</b> : null}
      {focused ? after : null}
      {" ".repeat(
        Math.max(
          0,
          width -
            prefix.length -
            visible.length -
            (focused && cursorColumn >= characters.length ? 1 : 0),
        ),
      )}
    </text>
  );
};
