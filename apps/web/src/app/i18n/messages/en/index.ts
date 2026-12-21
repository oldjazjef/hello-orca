import type { Translation } from "../../types";
import { admin } from "./admin";
import { auth } from "./auth";
import { board } from "./board";
import { chat } from "./chat";
import { common } from "./common";
import { external } from "./external";
import { harness } from "./harness";
import { host } from "./host";
import { knowledge } from "./knowledge";
import { project } from "./project";
import { providers } from "./providers";
import { references } from "./references";
import { schedules } from "./schedules";
import { shell } from "./shell";
import { teams } from "./teams";
import { ui } from "./ui";
import { workspace } from "./workspace";

/**
 * English is the source language: every message exists here first. Each area has its own file so parallel work
 * rarely touches the same file. See docs/translations.md.
 */
export const en = { common, shell, auth, workspace, admin, host, teams, providers, harness, board, project, references, knowledge, schedules, chat, ui, external } as const;

/** What every other language has to provide: exactly the keys of `en`, as strings. */
export type Messages = Translation<typeof en>;
