import type { MessageTree } from "../../types";

/** Texts of the app shell: sidebar, workspace switcher, user menu. */
export const shell = {
  userMenu: {
    label: "User menu",
    signedInAs: "Signed in as {email}",
    appearance: "Appearance",
    language: "Language",
    changePassword: "Change password",
    signOut: "Sign out",
    signOutEverywhere: "Sign out everywhere",
  },
  theme: { light: "Light", dark: "Dark", system: "System" },
} as const satisfies MessageTree;
