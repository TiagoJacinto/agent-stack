/* @jsxImportSource @opentui/react */
/**
 * Copied from termcn scroll-view.tsx
 * (github.com/shadcn-labs/termcn @ b3425a6c,
 * apps/web/registry/bases/opentui/ui/scroll-view.tsx)
 * and adapted so the checkbox tree owns arrow keys. See ./LICENSE.
 */
import { useKeyboard } from "@opentui/react";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";

import { useTheme } from "./theme.js";

export interface ScrollViewProps {
  height: number;
  children: ReactNode;
  contentHeight?: number;
  showScrollbar?: boolean;
  scrollbarColor?: string;
  thumbColor?: string;
  trackChar?: string;
  thumbChar?: string;
  scrollTop?: number;
  keyboard?: boolean;
}

export const ScrollView = ({
  height,
  children,
  contentHeight = 0,
  showScrollbar = true,
  scrollbarColor,
  thumbColor,
  trackChar = "│",
  thumbChar = "█",
  scrollTop: controlledScrollTop,
  keyboard = false,
}: ScrollViewProps) => {
  const theme = useTheme();
  const [internalScrollTop, setInternalScrollTop] = useState(0);
  const scrollTop = controlledScrollTop ?? internalScrollTop;

  const resolvedTrackColor = scrollbarColor ?? theme.colors.mutedForeground;
  const resolvedThumbColor = thumbColor ?? theme.colors.primary;

  const maxScroll = Math.max(0, contentHeight - height);

  const clampedScroll = Math.min(scrollTop, maxScroll);

  useKeyboard((key) => {
    if (!keyboard) return;
    if (key.name === "up") {
      setInternalScrollTop((s) => Math.max(0, s - 1));
    } else if (key.name === "down") {
      setInternalScrollTop((s) => Math.min(maxScroll > 0 ? maxScroll : s + 1, s + 1));
    } else if (key.name === "pageup") {
      setInternalScrollTop((s) => Math.max(0, s - height));
    } else if (key.name === "pagedown") {
      setInternalScrollTop((s) => (maxScroll > 0 ? Math.min(maxScroll, s + height) : s + height));
    } else if (key.name === "home") {
      setInternalScrollTop(0);
    } else if (key.name === "end" && maxScroll > 0) {
      setInternalScrollTop(maxScroll);
    }
  });

  const thumbSize = useMemo(() => {
    if (contentHeight <= height) {
      return height;
    }
    return Math.max(1, Math.round((height / contentHeight) * height));
  }, [contentHeight, height]);

  const thumbPosition = useMemo(() => {
    if (contentHeight <= height || maxScroll === 0) {
      return 0;
    }
    return Math.round((clampedScroll / maxScroll) * (height - thumbSize));
  }, [clampedScroll, maxScroll, height, thumbSize, contentHeight]);

  const scrollbar = useMemo(
    () =>
      Array.from({ length: height }, (_, i) => {
        const isThumb = i >= thumbPosition && i < thumbPosition + thumbSize;
        return { char: isThumb ? thumbChar : trackChar, isThumb };
      }),
    [height, thumbPosition, thumbSize, thumbChar, trackChar],
  );

  return (
    <box flexDirection="row" height={height} overflow="hidden">
      <box flexGrow={1} flexDirection="column" marginTop={-clampedScroll as number}>
        {children}
      </box>
      {showScrollbar && (
        <box width={1} flexDirection="column">
          {scrollbar.map((seg, i) => (
            <text key={i} fg={seg.isThumb ? resolvedThumbColor : resolvedTrackColor}>
              {seg.char}
            </text>
          ))}
        </box>
      )}
    </box>
  );
};
