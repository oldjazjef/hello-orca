import type { Messages } from "../en";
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

/** German. Typed as `Messages`, so the compiler reports missing and unknown keys. */
export const de: Messages = { common, shell, auth, workspace, admin, host, teams, providers, harness, board, project, references, knowledge, schedules, chat, ui, external };
