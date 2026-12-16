import type { MessageTree } from "../../types";

/** Words used all over the app. Area-specific texts belong in the area's own file. */
export const common = {
  save: "Save",
  cancel: "Cancel",
  close: "Close",
  delete: "Delete",
  edit: "Edit",
  send: "Send",
  back: "Back",
  retry: "Try again",
  loading: "Loading…",
  none: "–",
} as const satisfies MessageTree;
