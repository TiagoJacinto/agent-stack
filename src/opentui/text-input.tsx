/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn text-input.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/text-input.tsx)
 * and adapted so focus is controlled, the cursor starts at the end of a value,
 * and typed characters can come from the key sequence. See ./LICENSE.
 */
import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";

import { useTheme } from "./theme.js";

export interface TextInputProps {
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  focused?: boolean;
  width?: number;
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
}: TextInputProps) => {
  const theme = useTheme();
  const [cursorOffset, setCursorOffset] = useState(value.length);

  useEffect(() => {
    setCursorOffset(value.length);
  }, [value]);

  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "left") {
      setCursorOffset((offset) => Math.max(0, offset - 1));
      return;
    }
    if (key.name === "right") {
      setCursorOffset((offset) => Math.min(value.length, offset + 1));
      return;
    }
    if (key.name === "backspace" || key.name === "delete") {
      if (cursorOffset === 0) return;
      const next = value.slice(0, cursorOffset - 1) + value.slice(cursorOffset);
      setCursorOffset(cursorOffset - 1);
      onChange?.(next);
      return;
    }
    const typed = typedCharacter(key);
    if (typed === undefined) return;
    const next = value.slice(0, cursorOffset) + typed + value.slice(cursorOffset);
    setCursorOffset(cursorOffset + typed.length);
    onChange?.(next);
  });

  const display = value.length === 0 ? placeholder : value;
  const before = display.slice(0, cursorOffset);
  const cursorChar = cursorOffset < display.length ? display[cursorOffset] : "█";
  const after = display.slice(cursorOffset + (cursorOffset < display.length ? 1 : 0));

  return (
    <text fg={focused ? theme.colors.primary : theme.colors.foreground}>
      {focused ? before : display}
      {focused ? <b>{cursorChar}</b> : null}
      {focused ? after : null}
      {" ".repeat(Math.max(0, width - display.length))}
    </text>
  );
};
