/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn status-message.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/status-message.tsx)
 * and adapted to the local spinner. See ./LICENSE.
 */
import type { ReactNode } from "react";

import { Spinner } from "./spinner.js";
import { useTheme } from "./theme.js";

export type StatusVariant = "success" | "error" | "warning" | "info" | "loading" | "pending";

const ICONS: Record<Exclude<StatusVariant, "loading">, string> = {
  error: "✗",
  info: "ℹ",
  pending: "○",
  success: "✓",
  warning: "⚠",
};

export interface StatusMessageProps {
  variant?: StatusVariant;
  children: ReactNode;
}

export const StatusMessage = ({ variant = "info", children }: StatusMessageProps) => {
  const theme = useTheme();
  const color =
    variant === "success"
      ? "#22C55E"
      : variant === "error"
        ? "#EF4444"
        : variant === "loading"
          ? theme.colors.primary
          : theme.colors.foreground;

  return (
    <box flexDirection="row" paddingLeft={2}>
      {variant === "loading" ? <Spinner /> : <text fg={color}>{ICONS[variant]} </text>}
      <text fg={theme.colors.foreground}>{children}</text>
    </box>
  );
};
