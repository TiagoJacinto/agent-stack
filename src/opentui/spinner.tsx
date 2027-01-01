/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn spinner.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/spinner.tsx)
 * and adapted to animate with React state instead of termcn's Ink hook or
 * the cli-spinners package. See ./LICENSE.
 */
import { useEffect, useState } from "react";

import { useTheme } from "./theme.js";

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface SpinnerProps {
  label?: string;
  color?: string;
}

export const Spinner = ({ label, color }: SpinnerProps) => {
  const theme = useTheme();
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((current) => current + 1);
    }, 80);
    return () => clearInterval(timer);
  }, []);

  return (
    <text fg={color ?? theme.colors.primary}>
      {frames[frame % frames.length]} {label ?? ""}
    </text>
  );
};
