import { always } from "@antithesishq/bombadil";
import { CharSet } from "@antithesishq/bombadil/actions";
import { actions, extract } from "@antithesishq/bombadil/terminal";
import * as defaults from "@antithesishq/bombadil/terminal/defaults";

export const exitSuccess = defaults.exitSuccess;
export const noReplacementChars = defaults.noReplacementChars;

const rows = extract((state) =>
  Array.from({ length: state.grid.size.rows }, (_, index) => state.grid.rowText(index)),
);

// The tree contract has one selected row at every state. The frame is cleared
// before redraw, so navigation must never leave stale or duplicate markers.
export const exactlyOneTreeCursor = always(() => {
  const visibleMarkers = rows.current.filter((row) => row.includes("> ") && row.includes("["));
  return visibleMarkers.length === 1;
});

// Restrict generated input to navigation and cancellation keys. This keeps the
// campaign inside the configurator and avoids submitting a project on a fuzz run.
export const navigationActions = actions(() => [
  { TypeText: { CharSet: CharSet.fromLiterals("\u001b[A", "\u001b[B", "q") } },
]);
