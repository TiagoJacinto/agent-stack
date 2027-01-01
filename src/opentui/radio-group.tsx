/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn radio-group.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/radio-group.tsx)
 * and adapted with a focused prop and a horizontal layout. See ./LICENSE.
 */
import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";

import { useTheme } from "./theme.js";

export interface RadioOption<T> {
  value: T;
  label: string;
  hint?: string;
  disabled?: boolean;
}

export interface RadioGroupProps<T> {
  options: RadioOption<T>[];
  value?: T;
  onChange?: (value: T) => void;
  focused?: boolean;
  direction?: "vertical" | "horizontal";
  cursor?: string;
}

export const RadioGroup = <T,>({
  options,
  value: controlledValue,
  onChange,
  focused = true,
  direction = "horizontal",
  cursor: _cursor = "›",
}: RadioGroupProps<T>) => {
  const theme = useTheme();
  const [activeIndex, setActiveIndex] = useState(() => {
    if (controlledValue === undefined) return 0;
    const idx = options.findIndex((option) => option.value === controlledValue);
    return Math.max(idx, 0);
  });
  const selected = controlledValue;

  useEffect(() => {
    if (controlledValue === undefined) return;
    const idx = options.findIndex((option) => option.value === controlledValue);
    if (idx >= 0) setActiveIndex(idx);
  }, [controlledValue, options]);

  const move = (delta: number): void => {
    setActiveIndex((index) => {
      let next = index + delta;
      while (next >= 0 && next < options.length && options[next]?.disabled) {
        next += delta;
      }
      return next < 0 || next >= options.length ? index : next;
    });
  };

  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "left" || key.name === "up") move(-1);
    else if (key.name === "right" || key.name === "down") move(1);
    else if (key.name === " " || key.name === "space") {
      const option = options[activeIndex];
      if (option !== undefined && !option.disabled) onChange?.(option.value);
    }
  });

  return (
    <box flexDirection={direction === "horizontal" ? "row" : "column"}>
      {options.map((option, idx) => {
        const isActive = focused && idx === activeIndex;
        const isSelected = selected !== undefined && option.value === selected;
        const icon = isSelected ? "◉" : "○";
        return (
          <text
            key={String(option.value)}
            fg={isActive ? theme.colors.primary : theme.colors.foreground}
          >
            {icon} {option.label}
            {direction === "horizontal" ? "  " : ""}
          </text>
        );
      })}
    </box>
  );
};
