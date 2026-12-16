import { ignoredWorkspaceFiles } from "../../../shared/projects/git";
import {
  matchesSetupHashes,
  projectSetupInputs,
  setupCommandHash,
  verifyProjectSetup,
} from "../../../shared/projects/workspace-creation";
import type { ProjectSetupChoice } from "../../../shared/projects/workspace-creation";
import { isRecord } from "../present";
import {
  readWorkspaceSettings,
  updateWorkspaceSetting,
} from "../workspace-settings";

const COPY_KEY = "mischief.copyIgnoredItems";
const SETUP_KEY = "mischief.projectSetup";

export const previewProjectSetup = async (project: string) => {
  const [entries, { settings }, { hashes, suggestions }] = await Promise.all([
    ignoredWorkspaceFiles(project),
    readWorkspaceSettings(project),
    projectSetupInputs(project),
  ]);
  const setup = settings[SETUP_KEY];
  const command =
    isRecord(setup) && typeof setup.command === "string" ? setup.command : "";
  const review =
    isRecord(setup) &&
    (setup.approvedCommandHash !== setupCommandHash(command) ||
      !matchesSetupHashes(setup.inputHashes, hashes));
  const saved = settings[COPY_KEY];
  const previous = new Set<unknown>(Array.isArray(saved) ? saved : []);
  const selected = entries.filter((entry) => previous.has(entry));
  return { command, entries, hashes, review, selected, suggestions };
};

export const saveProjectSetup = async (
  project: string,
  choice: ProjectSetupChoice
): Promise<void> => {
  await verifyProjectSetup(project, choice);
  await updateWorkspaceSetting(project, SETUP_KEY, {
    approvedCommandHash: setupCommandHash(choice.command),
    command: choice.command,
    inputHashes: choice.hashes,
  });
  await updateWorkspaceSetting(project, COPY_KEY, choice.selected);
};
