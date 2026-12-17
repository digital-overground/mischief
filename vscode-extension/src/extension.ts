import { randomUUID } from "node:crypto";

import * as vscode from "vscode";

import { resolveDefaultAgent } from "../../shared/agents/status";
import type { AppSettings } from "../../shared/app-settings";
import { isAppSettings } from "../../shared/app-settings";
import { HostClient } from "../../shared/host/host-client";
import { ProfileDatabase } from "../../shared/profile/profile-database";
import { requestAgentInstall } from "./agents/install";
import type { AgentService } from "./agents/service";
import { AGENTS, AGENT_IDS, isAgentId } from "./agents/update";
import type { AgentId } from "./agents/update";
import { hostConnectionFactory } from "./host/host-agent-connection";
import { HostAgentService } from "./host/host-agent-service";
import { isNonEmpty } from "./present";
import { locateWorkspace, Projects } from "./projects/projects";
import {
  addOnInstallCommand,
  commandExists,
  missingRecommendedAddons,
} from "./setup";
import type { SoftwareRequirement } from "./setup";
import { magpiAcpExtension } from "./threads/acp/magpi-acp";
import { Threads } from "./threads/threads/threads";
import { MischiefView, registerMischiefView } from "./view";
import type { ThreadSetup } from "./view";
import type { SetupStep } from "./webview/protocol";

const ADDONS_OFFERED_KEY = "mischief.addonsOffered";
const PROJECTS_KEY = "mischief.projects";
const PROJECTS_VERSION_KEY = "mischief.profileDatabaseProjectsVersion";
let database: ProfileDatabase | undefined;
let activeThreads: Threads | undefined;

const defaultAgentSetting = (
  sharedAgent?: AppSettings["defaultAgent"]
): AgentId | undefined => {
  if (sharedAgent !== undefined) {
    return sharedAgent ?? undefined;
  }
  const value = vscode.workspace
    .getConfiguration("mischief")
    .get<unknown>("defaultAgent");
  return isAgentId(value) ? value : undefined;
};

const configuredAvailableAgent = (
  manager: AgentService,
  defaultAgent?: AppSettings["defaultAgent"]
): AgentId | undefined =>
  resolveDefaultAgent(
    manager.availableAgents(),
    defaultAgentSetting(defaultAgent)
  );

const softwareSetup = (
  manager: AgentService,
  storage: vscode.Memento,
  defaultAgent: () => AgentId | undefined
): ThreadSetup => {
  let installingAddons = false;
  let waitingFor: SoftwareRequirement | undefined;
  let selectedAgent: AgentId | undefined;
  const nextRequirement = (): SoftwareRequirement | undefined =>
    manager.availableAgents().length > 0 ? undefined : "agents";
  const prompt = (agentId?: AgentId): SetupStep | undefined => {
    selectedAgent = agentId ?? selectedAgent;
    const requirement = nextRequirement();
    if (requirement) {
      if (waitingFor && waitingFor !== requirement) {
        waitingFor = undefined;
      }
      if (requirement === "node") {
        return {
          id: "node",
          message: waitingFor
            ? "Install Node.js 22.19 or newer and npm, then press Enter to check again."
            : "Node.js 22.19 or newer and npm are required. Press Enter to open the Node.js install page.",
        };
      }
      if (requirement === "git") {
        return {
          id: "git",
          message: waitingFor
            ? "Install Git, then press Enter to check again."
            : "Git was not detected. Press Enter to open the Git install page.",
        };
      }
      return {
        id: "agents",
        message:
          "At least one Agent ACP is required. Press Enter to choose MagPi, Claude Agent, or Codex to install in Mischief-owned storage. Updates are currently manual.",
      };
    }
    waitingFor = undefined;
    if (installingAddons) {
      return {
        id: "installing-addons",
        message:
          "The selected add-ons are installing in the Mischief Setup terminal. When it finishes, press Enter to continue.",
      };
    }
    const addons = missingRecommendedAddons();
    return storage.get<boolean>(ADDONS_OFFERED_KEY, false) ||
      addons.length === 0 ||
      (selectedAgent ?? defaultAgent()) !== "magpi-acp" ||
      !manager.availableAgents().includes("magpi-acp") ||
      (manager.piCli() === undefined && !commandExists("pi"))
      ? undefined
      : {
          id: "addons",
          message:
            "Recommended Pi add-ons. Select what to install, then press Enter to continue.",
          options: addons,
        };
  };

  return {
    advance: async (selected) => {
      const requirement = nextRequirement();
      if (requirement === "agents") {
        const choice = await vscode.window.showQuickPick(
          AGENT_IDS.map((id) => ({ id, label: AGENTS[id].name })),
          { title: "Choose an Agent to install" }
        );
        if (choice) {
          await requestAgentInstall(manager, choice.id);
        }
        return prompt(choice?.id);
      }
      if (requirement && waitingFor === requirement) {
        return prompt();
      }
      if (waitingFor) {
        waitingFor = undefined;
        return prompt();
      }
      if (requirement) {
        waitingFor = requirement;
        if (requirement === "node") {
          await vscode.env.openExternal(
            vscode.Uri.parse("https://nodejs.org/en/download")
          );
        } else if (requirement === "git") {
          await vscode.env.openExternal(
            vscode.Uri.parse("https://git-scm.com/downloads")
          );
        }
        return prompt();
      }
      if (installingAddons) {
        installingAddons = false;
        return prompt();
      }

      await storage.update(ADDONS_OFFERED_KEY, true);
      const command = addOnInstallCommand(selected, manager.piCli());
      if (!isNonEmpty(command)) {
        return prompt();
      }
      installingAddons = true;
      const terminal = vscode.window.createTerminal("Mischief Setup");
      terminal.show();
      terminal.sendText(command, true);
      return prompt();
    },
    prompt,
  };
};

export const activate = async (
  context: vscode.ExtensionContext
): Promise<void> => {
  const output = vscode.window.createOutputChannel("Mischief");
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const workspace = isNonEmpty(folder)
    ? await locateWorkspace(folder)
    : undefined;
  const log = (message: string): void => {
    output.appendLine(message);
  };
  database = await ProfileDatabase.open({
    currentWorkspace: workspace?.path,
    instanceId: randomUUID(),
    log,
    profileDirectory: context.globalStorageUri.fsPath,
  });
  const projects = new Projects(database);
  if (context.globalState.get<number>(PROJECTS_VERSION_KEY, 0) < 1) {
    await projects.importPreviousWorkspaces(
      context.globalState.get<unknown>(PROJECTS_KEY)
    );
    await context.globalState.update(PROJECTS_VERSION_KEY, 1);
  }
  const hostClient = HostClient.watch();
  let appSettings: AppSettings | undefined;
  let seededSettings = false;
  const hostAgents = new HostAgentService(hostClient);
  context.subscriptions.push({
    dispose: () => {
      hostAgents.dispose();
      hostClient.close();
    },
  });
  const createHostConnection = hostConnectionFactory(hostClient, (agentId) =>
    agentId === "magpi-acp" ? magpiAcpExtension : undefined
  );
  const threads = new Threads(
    database,
    createHostConnection,
    configuredAvailableAgent(hostAgents),
    hostClient
  );
  activeThreads = threads;
  const view = new MischiefView(
    projects,
    threads,
    context.extensionUri,
    context.globalState,
    database,
    softwareSetup(hostAgents, context.globalState, () =>
      configuredAvailableAgent(hostAgents, appSettings?.defaultAgent)
    ),
    hostAgents,
    hostClient
  );
  const seed = async (
    key: "defaultAgent" | "projectColors",
    value: AgentId | boolean
  ): Promise<void> => {
    try {
      await hostClient.request("setAppSetting", {
        key,
        onlyIfUnset: true,
        value,
      });
    } catch (error) {
      log(String(error));
    }
  };
  hostClient.onEvent((event) => {
    if (event.type === "appSettings" && isAppSettings(event.settings)) {
      appSettings = event.settings;
      if (!seededSettings) {
        seededSettings = true;
        const config = vscode.workspace.getConfiguration("mischief");
        const defaultAgent =
          config.inspect<unknown>("defaultAgent")?.globalValue;
        const projectColors = config.inspect<boolean>(
          "assignWorkspaceColors"
        )?.globalValue;
        if (appSettings.defaultAgent === undefined && isAgentId(defaultAgent)) {
          void seed("defaultAgent", defaultAgent);
        }
        if (
          appSettings.projectColors === undefined &&
          typeof projectColors === "boolean"
        ) {
          void seed("projectColors", projectColors);
        }
      }
      threads.setPreferredAgent(
        configuredAvailableAgent(hostAgents, appSettings.defaultAgent)
      );
      view.forwardAppSettings(appSettings);
    }
  });
  hostAgents.onChange((statuses) => {
    threads.setPreferredAgent(
      configuredAvailableAgent(hostAgents, appSettings?.defaultAgent)
    );
    view.forwardAgentStatuses(statuses);
  });
  hostClient.onConnectionChange((status) => {
    view.forwardHostConnection(status);
    if (status.state === "connected") {
      void hostAgents.refresh();
    }
  });
  context.subscriptions.push(output);
  registerMischiefView(context, view);

  context.subscriptions.push(
    vscode.commands.registerCommand("mischief.addWorkspace", async () => {
      await view.addWorkspace();
    }),
    vscode.commands.registerCommand("mischief.refresh", async () => {
      await view.refresh();
    }),
    vscode.commands.registerCommand("mischief.actions", () => {
      view.toggleProjectsMenu();
    }),
    vscode.commands.registerCommand("mischief.projects", () => {
      view.toggleProjectsMenu();
    }),
    vscode.commands.registerCommand("mischief.expandAll", () => {
      view.setAllExpanded(true);
    }),
    vscode.commands.registerCommand("mischief.collapseAll", () => {
      view.setAllExpanded(false);
    }),
    vscode.commands.registerCommand("mischief.newThread", async () => {
      await view.newThread();
    }),
    vscode.commands.registerCommand(
      "mischief.addSelectionToCurrentThread",
      async () => {
        await view.stageEditorSelection("current");
      }
    ),
    vscode.commands.registerCommand(
      "mischief.addSelectionToNewThread",
      async () => {
        await view.stageEditorSelection("new");
      }
    ),
    vscode.commands.registerCommand("mischief.settings", () => {
      view.showSettings();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("mischief.fontFamily")) {
        view.configurationChanged();
      }
      if (event.affectsConfiguration("mischief.appearance")) {
        view.appearanceChanged();
      }
      if (event.affectsConfiguration("mischief.defaultAgent")) {
        threads.setPreferredAgent(
          configuredAvailableAgent(hostAgents, appSettings?.defaultAgent)
        );
      }
    })
  );

  try {
    await view.initialize(folder);
    output.appendLine("Mischief activated");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`Activation failed: ${message}`);
    void vscode.window.showErrorMessage(`Mischief: ${message}`);
  }
};

export const deactivate = async (): Promise<void> => {
  await activeThreads?.dispose();
  activeThreads = undefined;
  await database?.dispose();
  database = undefined;
};
