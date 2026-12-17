/* oxlint-disable no-await-in-loop, promise/avoid-new -- packaged-browser smoke checks poll DOM changes using browser timers. */
// Executed inside the packaged WKWebView against a disposable Host and fake Agent.
/** @param {number} milliseconds Time for the UI to commit. */
const delay = async (milliseconds) => {
  await new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
};
/**
 * @param {() => boolean | undefined} predicate Condition to wait for.
 * @param {string} label Failure description.
 */
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate() === true) {
      return;
    }
    await delay(25);
  }
  throw new Error(`${label}: ${document.body.textContent?.slice(0, 800)}`);
};
/**
 * @param {boolean | undefined} condition Expected result.
 * @param {string} label Failure description.
 */
const check = (condition, label) => {
  if (condition !== true) {
    throw new Error(label);
  }
};
await waitFor(
  () =>
    [...document.querySelectorAll("button")].some((button) =>
      button.textContent?.includes("UI smoke Thread")
    ),
  "Thread list did not load"
);
[...document.querySelectorAll("button")]
  .find((button) => button.textContent?.includes("UI smoke Thread"))
  ?.click();
await waitFor(
  () =>
    document.querySelector('#composer[contenteditable="true"]') !== null &&
    document.querySelector("#transcript")?.textContent?.includes("History 299"),
  "Thread did not load"
);
/** @type {unknown} */
const viewBeforeResize = window.history.state;
check(
  typeof viewBeforeResize === "object" &&
    viewBeforeResize !== null &&
    "threadId" in viewBeforeResize &&
    typeof viewBeforeResize.threadId === "string",
  "Selection is not saved for reload"
);
check(
  [...document.querySelectorAll("#transcript strong")].some(
    (element) => element.textContent === "restored"
  ),
  "Restored Markdown was not rendered"
);
check(
  document.querySelector(".composer-placeholder") !== null &&
    document.activeElement !== document.querySelector("#composer"),
  "Composer hint absent before the first click"
);
const messageBody = document.querySelector("#transcript .body.markdown");
if (!(messageBody instanceof HTMLElement)) {
  throw new Error("Markdown message body missing");
}
const openedLinks = [];
window.externalLinksForSmoke = (url) => openedLinks.push(url);
const webLink = document.createElement("a");
webLink.href = "https://example.com/mischief-link-smoke";
webLink.target = "_blank";
webLink.textContent = "Open in browser";
messageBody.append(webLink);
webLink.click();
await waitFor(
  () => openedLinks.length === 1,
  "New-tab transcript link did not open the browser"
);
check(
  location.protocol === "file:",
  "Browser link replaced the Mischief window"
);
webLink.removeAttribute("target");
webLink.click();
await waitFor(
  () => openedLinks.length === 2 && location.protocol === "file:",
  "Transcript link did not open the browser without replacing Mischief"
);
const turnSummary = document.querySelector("#transcript .turn-summary");
if (!(turnSummary instanceof HTMLButtonElement)) {
  throw new Error("Turn summary control missing");
}
turnSummary.click();
await waitFor(
  () => turnSummary.getAttribute("aria-expanded") === "true",
  "Turn did not expand"
);
turnSummary.click();
await waitFor(
  () => turnSummary.getAttribute("aria-expanded") === "false",
  "Turn did not collapse"
);
const renameThread = document.querySelector("#thread-header #rename-thread");
if (!(renameThread instanceof HTMLButtonElement)) {
  throw new Error("Rename Thread control missing");
}
renameThread.click();
await waitFor(
  () =>
    document.querySelector("#thread-title")?.textContent ===
    "Renamed UI smoke Thread",
  "Native Rename Thread dialog did not rename the Thread"
);
check(
  document.querySelector("#navigator-list .workspace-row") !== null &&
    document.querySelector(".new-thread-agent") === null &&
    document.querySelector('.workspace-row [title="Open in VS Code"]') === null,
  "Workspace controls differ from the extension"
);
await waitFor(
  () =>
    document
      .querySelector(".workspace-row .workspace-label .name")
      ?.textContent?.trim() === "main",
  "Workspace Git branch was not shown in the shared navigator"
);
const footer = document.querySelector(".mac-thread .footer-row");
const configControls = footer?.querySelector("#configs");
const sendControl = footer?.querySelector("#send");
check(
  footer instanceof HTMLElement &&
    configControls instanceof HTMLElement &&
    sendControl instanceof HTMLButtonElement &&
    sendControl.getBoundingClientRect().right >=
      footer.getBoundingClientRect().right - 12 &&
    configControls.getBoundingClientRect().right <=
      sendControl.getBoundingClientRect().left,
  "Composer controls are not right-aligned like the extension"
);
const newThreadButton = document.querySelector(
  '#navigator-list .workspace-row [aria-label="New Thread"]'
);
if (!(newThreadButton instanceof HTMLButtonElement)) {
  throw new Error("New Thread control missing");
}
newThreadButton.click();
await waitFor(
  () =>
    document.querySelector(
      ".agent-dialog[open] .agent-options button:not(:disabled)"
    ) !== null,
  "Agent chooser did not open"
);
check(
  document.querySelectorAll(".agent-dialog[open] .agent-options button")
    .length === 3,
  "Agent chooser did not offer all three Agents"
);
const agentPicker = document.querySelector(".agent-dialog[open]");
check(
  agentPicker instanceof HTMLDialogElement &&
    agentPicker.getBoundingClientRect().left >= 0 &&
    agentPicker.getBoundingClientRect().right <= innerWidth,
  "Agent chooser is outside the window"
);
const missingAgent = [
  ...document.querySelectorAll(".agent-dialog[open] .agent-options button"),
].find((button) => button.textContent?.includes("Codex"));
if (!(missingAgent instanceof HTMLButtonElement)) {
  throw new Error("Codex Agent chooser action missing");
}
missingAgent.click();
await waitFor(
  () =>
    document
      .querySelector(".agent-dialog[open]")
      ?.textContent?.includes("Install Agent") === true,
  "Fresh-install Agent confirmation missing"
);
const backAgent = [
  ...document.querySelectorAll(".agent-dialog[open] button"),
].find((button) => button.textContent === "Back");
if (!(backAgent instanceof HTMLButtonElement)) {
  throw new Error("Agent install Back action missing");
}
backAgent.click();
await waitFor(
  () => document.querySelector(".agent-dialog[open] .agent-options") !== null,
  "Agent chooser did not return after declining install"
);
const cancelAgent = document.querySelector(".agent-dialog[open] .action");
if (!(cancelAgent instanceof HTMLButtonElement)) {
  throw new Error("Cancel Agent control missing");
}
cancelAgent.click();
await waitFor(
  () => document.querySelector(".agent-dialog") === null,
  "Agent chooser did not dismiss"
);
const toolbarRefresh = document.querySelector(
  '#workspace-header button[aria-label="Refresh"]'
);
const toolbarAdd = document.querySelector(
  '#workspace-header button[aria-label="Add Project"]'
);
if (
  !(toolbarRefresh instanceof HTMLButtonElement) ||
  !(toolbarAdd instanceof HTMLButtonElement)
) {
  throw new Error("Themed workspace buttons are missing");
}
check(
  toolbarRefresh.textContent.trim() === "" &&
    toolbarAdd.textContent.trim() === "" &&
    toolbarRefresh.title === "Refresh" &&
    toolbarAdd.title === "Add Project" &&
    toolbarRefresh.querySelector("svg") !== null &&
    toolbarAdd.querySelector("svg") !== null,
  "Projects toolbar must use icon-only buttons with tooltips"
);
for (const button of [toolbarRefresh, toolbarAdd]) {
  const icon = button.querySelector("svg")?.getBoundingClientRect();
  const bounds = button.getBoundingClientRect();
  const style = getComputedStyle(button);
  check(
    icon !== undefined &&
      Math.abs(icon.top + icon.height / 2 - (bounds.top + bounds.height / 2)) <
        1 &&
      style.paddingLeft === style.paddingRight &&
      style.paddingTop === style.paddingBottom,
    "Workspace toolbar button icon is off-center or padding is uneven"
  );
}
toolbarRefresh.click();
// shortcut: NSOpenPanel cannot display in a background smoke app; check its native picker in a foreground manual pass.
check(
  document.querySelector("#workspace-header-trigger") === null,
  "The macOS Workspaces header still has the redundant browse menu"
);
const navigator = document.querySelector(".thread-split-navigator");
const workspaceRow = document.querySelector("#navigator-list .workspace-row");
if (!(workspaceRow instanceof HTMLElement)) {
  throw new Error("Workspace row missing");
}
const rowBounds = workspaceRow.getBoundingClientRect();
workspaceRow.dispatchEvent(
  new MouseEvent("contextmenu", {
    bubbles: true,
    clientX: rowBounds.right - 12,
    clientY: rowBounds.top + rowBounds.height / 2,
  })
);
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions menu did not open"
);
const rowMenu = document.querySelector('.workspace-menu[role="menu"]');
const rowMenuAction = rowMenu?.querySelector('button[role="menuitem"]');
check(
  rowMenu instanceof HTMLElement &&
    navigator instanceof HTMLElement &&
    rowMenuAction instanceof HTMLButtonElement &&
    rowMenu.getBoundingClientRect().right <=
      navigator.getBoundingClientRect().right &&
    [...rowMenu.querySelectorAll('button[role="menuitem"]')].every((button) => {
      const bounds = button.getBoundingClientRect();
      return (
        bounds.bottom <= innerHeight &&
        bounds.top >= 0 &&
        rowMenu.contains(
          document.elementFromPoint(bounds.left + 12, bounds.top + 12)
        )
      );
    }),
  "Workspace actions are clipped or missing"
);
document.dispatchEvent(
  new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
);
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') === null,
  "Workspace actions menu did not dismiss"
);
const disclosure = document.querySelector("#navigator-list .workspace-toggle");
if (!(disclosure instanceof HTMLButtonElement)) {
  throw new Error("Workspace disclosure missing");
}
disclosure.click();
await waitFor(
  () => document.querySelector("#navigator-list .thread-row") === null,
  "Workspace did not collapse"
);
disclosure.click();
await waitFor(
  () => document.querySelector("#navigator-list .thread-row") !== null,
  "Workspace did not expand"
);
const userBody = document.querySelector(
  ".mac-thread .entry.user .entry-content"
);
const turn = userBody?.closest(".conversation-turn");
check(
  userBody instanceof HTMLElement &&
    turn instanceof HTMLElement &&
    userBody.getBoundingClientRect().width >=
      turn.getBoundingClientRect().width - 2,
  "User Thread entries do not fill the transcript width"
);
const divider = document.querySelector(
  '.thread-split-divider[role="separator"]'
);
if (!(divider instanceof HTMLElement)) {
  throw new Error("Resizable navigator divider missing");
}
const workspaceList = document.querySelector("#navigator-list");
const threadLabel = workspaceList?.querySelector(".thread-row .name");
const branchLabel = workspaceList?.querySelector(
  ".workspace-row .workspace-label .name"
);
if (!workspaceList || !threadLabel || !branchLabel) {
  throw new Error("Navigator overflow fixtures missing");
}
for (const label of [threadLabel, branchLabel]) {
  const text = label.lastChild;
  if (!(text instanceof Text)) {
    throw new Error("Navigator label text missing");
  }
  const original = text.data;
  text.data = `Long label ${"/long-unbroken-path".repeat(30)}`;
  check(
    label.scrollWidth > label.clientWidth &&
      getComputedStyle(label).textOverflow === "ellipsis" &&
      workspaceList.scrollWidth === workspaceList.clientWidth,
    "Long Navigator label makes the sidebar scroll sideways"
  );
  text.data = original;
}
const initialWidth = Number(divider.getAttribute("aria-valuenow"));
divider.dispatchEvent(
  new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })
);
await waitFor(
  () => Number(divider.getAttribute("aria-valuenow")) > initialWidth,
  "Navigator divider did not resize with the keyboard"
);
const split = document.querySelector(".thread-split");
if (!(split instanceof HTMLDivElement)) {
  throw new Error("Shared split view missing");
}
// Synthetic pointer events do not acquire native capture; the real gesture uses it.
let captured = false;
divider.setPointerCapture = () => {
  captured = true;
};
divider.releasePointerCapture = () => {
  captured = false;
};
divider.dispatchEvent(
  new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 })
);
await waitFor(
  () => captured && split.classList.contains("dragging"),
  "Drag did not start"
);
const draggedWidth = Number(divider.getAttribute("aria-valuenow"));
const splitLeft = split.getBoundingClientRect().left;
/** @param {number} offset Drag distance from the initial divider. */
const moveDivider = (offset) => {
  divider.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      clientX: splitLeft + draggedWidth + offset,
      pointerId: 1,
    })
  );
};
// Background smoke windows can suspend animation frames. Drive this one explicitly.
const requestFrame = window.requestAnimationFrame;
/** @type {FrameRequestCallback[]} */
const resizeFrames = [];
window.requestAnimationFrame = (frame) => resizeFrames.push(frame);
try {
  moveDivider(16);
  moveDivider(32);
  moveDivider(48);
  check(
    resizeFrames.length === 1 &&
      Number(divider.getAttribute("aria-valuenow")) === draggedWidth,
    "Pointer moves were not coalesced into one animation frame"
  );
  resizeFrames[0]?.(performance.now());
} finally {
  window.requestAnimationFrame = requestFrame;
}
check(
  Number(divider.getAttribute("aria-valuenow")) === draggedWidth + 48,
  "The animation frame did not use the latest drag position"
);
moveDivider(64);
divider.dispatchEvent(
  new PointerEvent("pointerup", { bubbles: true, pointerId: 1 })
);
await waitFor(
  () => !captured && !split.classList.contains("dragging"),
  "Drag did not finish"
);
/** @type {unknown} */
const viewAfterResize = window.history.state;
check(
  typeof viewAfterResize === "object" &&
    viewAfterResize !== null &&
    "navigatorWidth" in viewAfterResize &&
    viewAfterResize.navigatorWidth === draggedWidth + 64 &&
    viewAfterResize.navigatorWidth ===
      Number(divider.getAttribute("aria-valuenow")),
  "The last drag position was not applied and saved on release"
);
const workspaceTitle = document.querySelector("#workspace-title");
const attentionStatus = document.querySelector(
  ".mac-status-bar .status-attention"
);
check(
  workspaceTitle !== null &&
    workspaceTitle.getBoundingClientRect().right <=
      toolbarRefresh.getBoundingClientRect().left &&
    toolbarRefresh.getBoundingClientRect().right <=
      toolbarAdd.getBoundingClientRect().left &&
    attentionStatus !== null &&
    attentionStatus.getBoundingClientRect().top >=
      split.getBoundingClientRect().bottom &&
    attentionStatus.textContent.includes("need attention"),
  "Workspace actions or the bottom attention count are misplaced"
);
const settingsGear = document.querySelector(
  '.mac-status-bar button[aria-label="Open App Settings"]'
);
if (!(settingsGear instanceof HTMLButtonElement)) {
  throw new Error("App Settings gear missing");
}
check(
  document.querySelector(".mac-status-bar .diagnostics") === null,
  "Diagnostics remained in the status bar"
);
settingsGear.click();
const appSettings = document.querySelector("#settings-dialog");
if (!(appSettings instanceof HTMLDialogElement)) {
  throw new Error("App Settings dialog missing");
}
check(appSettings.open, "Settings did not open");
/** @param {string} name Settings tab label. */
const clickSettingsTab = (name) => {
  const tab = appSettings.querySelector(`#settings-tab-${name}`);
  if (!(tab instanceof HTMLButtonElement)) {
    throw new Error(`Missing Settings tab: ${name}`);
  }
  tab.click();
};
clickSettingsTab("Diagnostics");
await waitFor(
  () =>
    appSettings
      .querySelector(
        "#settings-panel-Diagnostics:not([hidden]) .settings-diagnostics"
      )
      ?.textContent.includes("Notification permission") === true,
  "Diagnostics tab did not show notification permission"
);
clickSettingsTab("Appearance");
await waitFor(
  () =>
    appSettings.querySelector(
      "#settings-panel-Appearance:not([hidden]) .appearance-settings"
    ) !== null,
  "Appearance tab did not open"
);
const systemScheme = matchMedia("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";
/** @param {string} label Appearance control label. */
const clickAppearance = (label) => {
  const button = [
    ...appSettings.querySelectorAll(".appearance-settings button"),
  ].find((candidate) =>
    (
      (candidate.querySelector(".appearance-caption") ?? candidate)
        .textContent ?? ""
    ).startsWith(label)
  );
  if (!(button instanceof HTMLButtonElement)) {
    throw new Error(`Appearance button missing: ${label}`);
  }
  button.click();
};
clickAppearance("light");
await waitFor(
  () =>
    appSettings.querySelector('.appearance-modes button[aria-pressed="true"]')
      ?.textContent === "light",
  "Light mode was not selected"
);
clickAppearance("For Visibility");
await waitFor(
  () =>
    document.documentElement.dataset.palette === "sandstone" &&
    getComputedStyle(document.body).backgroundColor === "rgb(255, 249, 239)" &&
    !matchMedia("(prefers-color-scheme: dark)").matches,
  "Light palette did not reach the client and native window"
);
clickAppearance("dark");
await waitFor(
  () =>
    document.documentElement.dataset.palette === "tokyo-night-storm" &&
    matchMedia("(prefers-color-scheme: dark)").matches,
  "Dark mode did not reach the native window"
);
clickAppearance("You’re Absolutely Right");
await waitFor(
  () =>
    document.documentElement.dataset.palette === "dusk" &&
    getComputedStyle(document.body).backgroundColor === "rgb(39, 42, 56)",
  "You’re Absolutely Right did not apply Whitby Bay's background"
);
clickAppearance("system");
await waitFor(
  () => document.documentElement.dataset.colorScheme === systemScheme,
  "System mode did not restore the macOS appearance"
);
appSettings.close();
check(
  document.querySelector('footer input[type="file"]') === null,
  "Unapproved Image attachment control remains"
);
const composer = document.querySelector("#composer");
const send = document.querySelector("#send");
if (
  !(composer instanceof HTMLDivElement) ||
  !(send instanceof HTMLButtonElement)
) {
  throw new Error("Shared composer missing");
}
await waitFor(
  () => document.querySelector("#skill-picker-button:not(:disabled)") !== null,
  "Host Agent skills did not reach the shared footer"
);
const skills = document.querySelector("#skill-picker-button");
if (!(skills instanceof HTMLButtonElement)) {
  throw new Error("Skills control missing");
}
skills.click();
await waitFor(
  () =>
    document
      .querySelector("#skill-picker-popup")
      ?.textContent?.includes("review") === true,
  "Skill picker did not show Host commands"
);
skills.click();
await waitFor(
  () =>
    document.querySelector("#history-control button:not(:disabled)") !== null,
  "Message history footer control did not receive transcript data"
);
const messageHistory = document.querySelector("#history-control button");
if (!(messageHistory instanceof HTMLButtonElement)) {
  throw new Error("Message history control missing");
}
messageHistory.click();
await waitFor(
  () =>
    document
      .querySelector("#history-list")
      ?.textContent?.includes("History 299") === true,
  "Message history popup did not show the shared transcript"
);
messageHistory.click();
await waitFor(
  () =>
    document.querySelector('#usage[aria-label="Context usage 25%"]') !== null,
  "Context usage did not reach the shared footer"
);
const usage = document.querySelector("#usage");
if (!(usage instanceof HTMLButtonElement)) {
  throw new Error("Usage control missing");
}
usage.click();
check(
  document.querySelector("#usage-menu")?.textContent?.includes("25%") === true,
  "Context usage details did not open"
);
usage.click();
const composerPlaceholder = document.querySelector(".composer-placeholder");
if (!(composerPlaceholder instanceof HTMLElement)) {
  throw new Error("Composer hint missing");
}
check(
  getComputedStyle(composerPlaceholder).display !== "none",
  "Empty composer hint missing before focus"
);
composer.focus();
await waitFor(
  () =>
    document.activeElement === composer &&
    (!document.hasFocus() ||
      getComputedStyle(composerPlaceholder).visibility === "hidden"),
  "Composer did not focus or its hint stayed visible in the active window"
);
const caret = window.getSelection();
check(
  document.querySelector(".composer-placeholder") === composerPlaceholder &&
    caret?.isCollapsed === true &&
    composer.contains(caret.anchorNode),
  "Focusing the empty composer removed the hint node or editing selection"
);
check(
  getComputedStyle(composer, "::before").content === "none",
  "Empty focused composer draws a fake caret"
);
// oxlint-disable-next-line typescript/no-deprecated -- drive the packaged WebKit editor's real typing path.
document.execCommand("insertText", false, "x");
await waitFor(
  () => composer.textContent === "x",
  "Typing into the empty composer did not insert text"
);
// oxlint-disable-next-line typescript/no-deprecated -- model Backspace in the packaged WKWebView.
document.execCommand("delete");
await waitFor(
  () => composer.textContent === "",
  "Backspace did not empty the composer"
);
check(
  window.getSelection()?.isCollapsed === true &&
    composer.contains(window.getSelection()?.anchorNode ?? null) &&
    getComputedStyle(composer, "::before").content === "none",
  "Backspace removed the editing selection or introduced a fake caret"
);
composer.blur();
await waitFor(() => {
  const hint = document.querySelector(".composer-placeholder");
  return (
    hint instanceof HTMLElement &&
    getComputedStyle(hint).visibility === "visible"
  );
}, "Composer hint did not return on blur");
/** @param {string} text Prompt to enter through the shared Lexical editor. */
const type = (text) => {
  composer.focus();
  // oxlint-disable-next-line typescript/no-deprecated -- WebKit's editing command drives the real contenteditable in this packaged smoke test.
  document.execCommand("selectAll");
  // oxlint-disable-next-line typescript/no-deprecated -- WebKit's editing command drives the real contenteditable in this packaged smoke test.
  if (!document.execCommand("insertText", false, text)) {
    throw new Error("Could not type into the shared composer");
  }
};
/** @param {Element} element Control that must fit inside the window. */
const visible = (element) => {
  const bounds = element.getBoundingClientRect();
  return (
    bounds.width > 0 &&
    bounds.height > 0 &&
    bounds.top >= 0 &&
    bounds.bottom <= innerHeight
  );
};
check(
  visible(composer) && visible(send),
  "Composer/Send is outside the visible window"
);
await waitFor(
  () =>
    document
      .querySelector('button[aria-label="Model"]')
      ?.textContent?.includes("Fast"),
  "Initial Host model was not displayed"
);
const model = document.querySelector('button[aria-label="Model"]');
if (!(model instanceof HTMLButtonElement)) {
  throw new Error("Model control missing");
}
model.click();
await waitFor(
  () =>
    [...document.querySelectorAll('button[role="option"]')].some((option) =>
      option.textContent?.includes("Deep")
    ),
  "Model menu missing"
);
const modelMenu = document.querySelector('.config-menu[role="listbox"]');
const deepOption = [...document.querySelectorAll('button[role="option"]')].find(
  (option) => option.textContent?.includes("Deep")
);
check(
  modelMenu instanceof HTMLElement &&
    deepOption instanceof HTMLButtonElement &&
    visible(modelMenu) &&
    modelMenu.contains(
      document.elementFromPoint(
        deepOption.getBoundingClientRect().left + 8,
        deepOption.getBoundingClientRect().top + 8
      )
    ),
  "Model menu is offscreen or covered"
);
[...document.querySelectorAll("button")]
  .find(
    (option) =>
      option.getAttribute("role") === "option" &&
      option.textContent?.includes("Deep")
  )
  ?.click();
await waitFor(
  () =>
    document
      .querySelector('button[aria-label="Model"]')
      ?.textContent?.includes("Deep"),
  "Confirmed model change was not displayed"
);
await waitFor(
  () =>
    document
      .querySelector('button[aria-label="Thinking"]')
      ?.textContent?.includes("High"),
  "Thinking change from the other client was not displayed"
);
const thinking = document.querySelector('button[aria-label="Thinking"]');
if (!(thinking instanceof HTMLButtonElement)) {
  throw new Error("Thinking control missing");
}
thinking.click();
await waitFor(
  () => document.querySelector('.config-menu[aria-label="Thinking"]') !== null,
  "Thinking menu did not open"
);
const thinkingMenu = document.querySelector(
  '.config-menu[aria-label="Thinking"]'
);
if (!(thinkingMenu instanceof HTMLElement)) {
  throw new Error("Thinking menu is missing");
}
const firstThinkingOption = thinkingMenu.querySelector('[role="option"]');
check(
  visible(thinkingMenu) &&
    firstThinkingOption instanceof HTMLElement &&
    thinkingMenu.contains(
      document.elementFromPoint(
        firstThinkingOption.getBoundingClientRect().left + 8,
        firstThinkingOption.getBoundingClientRect().top + 8
      )
    ),
  "Thinking menu is offscreen or covered"
);
const lowThinking = [...thinkingMenu.querySelectorAll('[role="option"]')].find(
  (option) => option.textContent?.includes("Low")
);
if (!(lowThinking instanceof HTMLButtonElement)) {
  throw new Error("Low Thinking action missing");
}
lowThinking.click();
await waitFor(
  () =>
    document
      .querySelector('button[aria-label="Thinking"]')
      ?.textContent?.includes("Low"),
  "Thinking choice was not applied"
);
const lowTrigger = document.querySelector('button[aria-label="Thinking"]');
if (!(lowTrigger instanceof HTMLButtonElement)) {
  throw new Error("Thinking control disappeared");
}
lowTrigger.click();
await waitFor(
  () => document.querySelector('.config-menu[aria-label="Thinking"]') !== null,
  "Thinking menu did not reopen"
);
const highThinking = [
  ...document.querySelectorAll(
    '.config-menu[aria-label="Thinking"] [role="option"]'
  ),
].find((option) => option.textContent?.includes("High"));
if (!(highThinking instanceof HTMLButtonElement)) {
  throw new Error("High Thinking action missing");
}
highThinking.click();
await waitFor(
  () =>
    document
      .querySelector('button[aria-label="Thinking"]')
      ?.textContent?.includes("High"),
  "Thinking choice did not restore"
);
type("@pack");
await waitFor(
  () =>
    [...document.querySelectorAll('#context-suggestions [role="option"]')].some(
      (option) => option.textContent?.includes("@package.json")
    ),
  "Workspace file suggestions did not reach the shared composer"
);
type("Send smoke");
await delay(50);
send.click();
await waitFor(
  () =>
    document
      .querySelector("#transcript")
      ?.textContent?.includes("Reply to Send smoke"),
  "Send did not display the Agent reply"
);
await waitFor(
  () => composer.textContent?.trim() === "",
  "Accepted prompt was not cleared"
);
type("Enter smoke");
await delay(50);
composer.dispatchEvent(
  new KeyboardEvent("keydown", {
    bubbles: true,
    isComposing: true,
    key: "Enter",
  })
);
composer.dispatchEvent(
  new KeyboardEvent("keydown", { bubbles: true, key: "Enter", shiftKey: true })
);
check(
  composer.textContent?.includes("Enter smoke") &&
    composer.contentEditable === "true",
  "IME or Shift+Enter submitted the prompt"
);
composer.dispatchEvent(
  new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
);
await waitFor(
  () =>
    document
      .querySelector("#transcript")
      ?.textContent?.includes("Reply to Enter smoke"),
  "Enter did not display the Agent reply"
);
await waitFor(
  () =>
    document.querySelector("#transcript h2")?.textContent?.includes("Reply"),
  "Markdown heading was not rendered"
);
check(
  [...document.querySelectorAll("#transcript strong")].some(
    (element) => element.textContent === "bold"
  ),
  "Markdown emphasis missing"
);
check(
  document
    .querySelector("#transcript pre code")
    ?.textContent?.includes("const x = 1"),
  "Code fence missing"
);
check(
  document.querySelector("#transcript ul li")?.textContent === "item",
  "Markdown list missing"
);
check(
  document.querySelector(
    '#transcript script, #transcript img[onerror], #transcript a[href^="javascript:"]'
  ) === null,
  "Unsafe Markdown rendered as active content"
);
await waitFor(
  () =>
    document.querySelector("#interaction-form") !== null &&
    document.activeElement !== composer &&
    composer.getAttribute("aria-placeholder") ===
      "Add context or type a custom response",
  "Elicitation did not update the placeholder and unfocus the composer"
);
const requestQuestion = document.querySelector("#interaction-question");
const requestForm = document.querySelector("#interaction-form");
check(
  requestQuestion !== null &&
    requestForm !== null &&
    requestQuestion.closest(".thread-elicitation") !== null &&
    requestQuestion.closest(".thread-elicitation") ===
      requestForm.closest(".thread-elicitation") &&
    requestQuestion.closest(".mac-transcript") === null &&
    requestForm.getBoundingClientRect().top -
      requestQuestion.getBoundingClientRect().bottom <
      24,
  "Elicitation question and answer controls are not grouped above the composer"
);
check(
  send.getAttribute("aria-label") === "Send" &&
    !send.classList.contains("stop"),
  "Elicitation composer shows Stop instead of Send"
);
type("Do the footer first");
await delay(50);
send.click();
await waitFor(
  () =>
    document
      .querySelector("#transcript")
      ?.textContent?.includes("Answer accepted; still working"),
  "Agent did not receive the elicitation answer"
);
await waitFor(
  () =>
    document.querySelector(
      '#processing[role="status"][aria-label="Agent is working"]:not([hidden])'
    ) !== null &&
    document.querySelector(".thread-row .thread-status.active") !== null,
  "Running Thread has no working indicator"
);
await waitFor(
  () => document.querySelector("#interaction-form") === null,
  "Answered elicitation still occupies the composer"
);
check(
  send.getAttribute("aria-label") === "Stop" && send.classList.contains("stop"),
  "Composer did not restore Stop when the Agent resumed"
);
check(
  !document.body.textContent?.includes("Choose the next step"),
  "Answered elicitation question remains visible"
);
const transcriptScroll = document.querySelector(".mac-transcript");
if (!(transcriptScroll instanceof HTMLDivElement)) {
  throw new Error("Transcript scroller missing");
}
check(
  transcriptScroll.scrollHeight -
    transcriptScroll.scrollTop -
    transcriptScroll.clientHeight <
    100,
  "Streaming reply did not follow the scroll tail"
);
check(
  document
    .querySelector("#transcript")
    ?.textContent?.includes("History 0\n") !== true,
  "History was not initially windowed"
);
const loadOlder = document.querySelector("#chat-content > button");
if (!(loadOlder instanceof HTMLButtonElement)) {
  throw new Error("Load older messages control missing");
}
loadOlder.click();
await waitFor(
  () =>
    document.querySelector("#transcript")?.textContent?.includes("History 150"),
  "Load older messages did not fetch a transcript page"
);
for (let page = 0; page < 4; page += 1) {
  transcriptScroll.scrollTop = 0;
  transcriptScroll.dispatchEvent(new Event("scroll", { bubbles: true }));
  await delay(150);
  if (
    document
      .querySelector("#transcript")
      ?.textContent?.includes("History 0") === true
  ) {
    break;
  }
}
await waitFor(
  () =>
    document.querySelector("#transcript")?.textContent?.includes("History 0"),
  "Scrolling did not request older Host pages"
);
check(
  transcriptScroll.scrollTop > 0,
  "Loading older messages lost the scroll anchor"
);
check(
  [...document.querySelectorAll("#transcript .entry")].filter((entry) =>
    entry.textContent?.includes("Reply to Enter smoke")
  ).length === 1,
  "Reply was duplicated"
);
await waitFor(
  () =>
    document.querySelector("#thread-header #close-thread:not(:disabled)") !==
    null,
  "Finished Thread cannot be closed"
);
check(
  document.querySelector('.thread-row [aria-label="Close Thread"]') !== null,
  "Thread row has no Close action"
);
const closeButton = document.querySelector(
  '.thread-row [aria-label="Close Thread"]'
);
if (!(closeButton instanceof HTMLButtonElement)) {
  throw new Error("Close Thread button missing");
}
closeButton.click();
await waitFor(
  () =>
    document.querySelector(".mac-thread") === null &&
    !document.body.textContent?.includes("UI smoke Thread"),
  "Close Thread did not unregister the Thread"
);
newThreadButton.click();
await waitFor(
  () =>
    document.querySelector(
      ".agent-dialog[open] .agent-options button:not(:disabled)"
    ) !== null,
  "New Thread Agent chooser did not reopen"
);
const magpi = [
  ...document.querySelectorAll(".agent-dialog[open] .agent-options button"),
].find((button) => button.textContent?.includes("MagPi"));
if (!(magpi instanceof HTMLButtonElement)) {
  throw new Error("MagPi Agent action missing");
}
magpi.click();
await waitFor(
  () => document.querySelector(".mac-thread #close-thread") !== null,
  "New Thread Agent selection did not create a Thread"
);
const headerClose = document.querySelector(".mac-thread #close-thread");
if (!(headerClose instanceof HTMLButtonElement)) {
  throw new Error("Thread header Close action missing");
}
headerClose.click();
await waitFor(
  () => document.querySelector(".mac-thread") === null,
  "Thread header Close action did not close the new Thread"
);
const rowActions = document.querySelector(
  '#navigator-list .workspace-row [aria-label="Workspace actions"]'
);
if (!(rowActions instanceof HTMLButtonElement)) {
  throw new Error("Workspace actions button missing");
}
rowActions.click();
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions button did not open its menu"
);
const projectLabels = [
  "Start work on issue",
  "Add Workspace",
  "Project Settings",
];
for (const label of projectLabels) {
  check(
    [...document.querySelectorAll('.workspace-menu[role="menu"] button')].some(
      (button) => button.textContent?.includes(label)
    ),
    `${label} action missing`
  );
}
const settingsAction = [
  ...document.querySelectorAll('.workspace-menu[role="menu"] button'),
].find((button) => button.textContent?.includes("Project Settings"));
if (!(settingsAction instanceof HTMLButtonElement)) {
  throw new Error("Project Settings missing");
}
settingsAction.click();
await waitFor(
  () => document.querySelector("#project-setup-dialog[open]") !== null,
  "Project Settings did not load from Host"
);
const settingsSave = document.querySelector(
  "#project-setup-dialog .project-setup-actions .primary"
);
if (!(settingsSave instanceof HTMLButtonElement)) {
  throw new Error("Project Settings save missing");
}
const settingsDialog = settingsSave.closest("dialog");
const ignoredFiles = settingsDialog?.querySelector(".project-setup-files");
const settingsContent = settingsDialog?.querySelector(".project-setup-content");
const ignoredToggle = ignoredFiles?.querySelector("summary");
if (
  !settingsDialog ||
  !ignoredFiles ||
  !(ignoredToggle instanceof HTMLElement)
) {
  throw new Error("Ignored files list missing");
}
const settingsHeight = settingsDialog.getBoundingClientRect().height;
const saveTop = settingsSave.getBoundingClientRect().top;
ignoredToggle.click();
await waitFor(
  () => ignoredFiles.scrollHeight > ignoredFiles.clientHeight,
  "Expanded ignored files do not overflow their internal scroller"
);
ignoredFiles.scrollTop = ignoredFiles.scrollHeight;
check(
  ignoredFiles.scrollTop > 0 &&
    settingsContent?.scrollHeight === settingsContent?.clientHeight &&
    settingsDialog.getBoundingClientRect().height === settingsHeight &&
    settingsSave.getBoundingClientRect().top === saveTop &&
    settingsSave.getBoundingClientRect().bottom <=
      settingsDialog.getBoundingClientRect().bottom,
  "Scrolling ignored files resized Project Settings or moved Save"
);
settingsSave.click();
await waitFor(
  () => document.querySelector("#project-setup-dialog[open]") === null,
  "Project Settings did not close after save"
);
rowActions.click();
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions did not reopen after Project Settings"
);
const newWorkspaceAction = [
  ...document.querySelectorAll('.workspace-menu[role="menu"] button'),
].find((button) => button.textContent?.includes("Add Workspace"));
if (!(newWorkspaceAction instanceof HTMLButtonElement)) {
  throw new Error("Linked Workspace action missing");
}
newWorkspaceAction.click();
await waitFor(
  () => document.querySelector(".project-flow[open] input") !== null,
  "Linked Workspace name picker missing"
);
const workspaceName = document.querySelector(".project-flow[open] input");
if (!(workspaceName instanceof HTMLInputElement)) {
  throw new Error("Workspace name field missing");
}
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
  workspaceName,
  "smoke-branch"
);
workspaceName.dispatchEvent(new Event("input", { bubbles: true }));
const reviewWorkspace = document.querySelector(
  '.project-flow[open] button[type="submit"]'
);
if (!(reviewWorkspace instanceof HTMLButtonElement)) {
  throw new Error("Review Workspace action missing");
}
reviewWorkspace.click();
await waitFor(
  () => document.querySelector("#new-workspace-dialog[open]") !== null,
  "Linked Workspace review did not open"
);
check(
  document.querySelector(".project-flow[open]") === null,
  "The name picker remained open behind Workspace review"
);
check(
  document
    .querySelector("#new-workspace-dialog")
    ?.textContent?.includes("smoke-branch"),
  "Linked Workspace preview omitted branch"
);
const cancelWorkspace = document.querySelector(
  "#new-workspace-dialog .project-setup-actions button"
);
if (!(cancelWorkspace instanceof HTMLButtonElement)) {
  throw new Error("Cancel Workspace action missing");
}
cancelWorkspace.click();
await waitFor(
  () => document.querySelector("#new-workspace-dialog[open]") === null,
  "Cancel Workspace did not dismiss review"
);
rowActions.click();
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions did not reopen for issues"
);
const issueAction = [
  ...document.querySelectorAll('.workspace-menu[role="menu"] button'),
].find((button) => button.textContent?.includes("Start work on issue"));
if (!(issueAction instanceof HTMLButtonElement)) {
  throw new Error("Start work on issue missing");
}
issueAction.click();
await waitFor(
  () =>
    document
      .querySelector(".project-flow[open]")
      ?.textContent?.includes("GitHub") === true,
  "Issue provider picker did not open"
);
const cancelIssues = document.querySelector(
  ".project-flow[open] > button:last-child"
);
if (!(cancelIssues instanceof HTMLButtonElement)) {
  throw new Error("Cancel issue picker missing");
}
cancelIssues.click();
await waitFor(
  () => document.querySelector(".project-flow[open]") === null,
  "Issue picker did not dismiss"
);
rowActions.click();
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions did not reopen for History"
);
const historyAction = [
  ...document.querySelectorAll('.workspace-menu[role="menu"] button'),
].find((button) => button.textContent?.includes("Thread History"));
if (!(historyAction instanceof HTMLButtonElement)) {
  throw new Error("Thread History action missing");
}
historyAction.click();
await waitFor(
  () =>
    document.querySelector(
      "#history-dialog[open] .history-loading .thread-operation-spinner"
    ) !== null,
  "Thread History did not show its loading state"
);
const historyDialog = document.querySelector("#history-dialog[open]");
const historyStatus = historyDialog?.querySelector(".history-loading");
const historyResults = historyDialog?.querySelector(".history-results");
if (!historyDialog || !historyStatus || !historyResults) {
  throw new Error("Thread History loading state missing");
}
const loadingBounds = historyDialog.getBoundingClientRect();
const statusBounds = historyStatus.getBoundingClientRect();
const resultsBounds = historyResults.getBoundingClientRect();
check(
  Math.abs(
    statusBounds.y +
      statusBounds.height / 2 -
      (resultsBounds.y + resultsBounds.height / 2)
  ) < 2 &&
    getComputedStyle(historyStatus).justifyContent === "center" &&
    document.activeElement?.id === "history-dialog-title",
  "Thread History loading indicator was not centered or the title did not receive focus"
);
await waitFor(
  () =>
    document.querySelector("#history-dialog-title")?.textContent?.trim() ===
      "Thread History" &&
    [
      ...document.querySelectorAll(".agent-dialog[open] .agent-options button"),
    ].some((button) => button.textContent?.includes("Previous smoke Thread")),
  "Thread History did not show previous Agent sessions"
);
const loadedBounds = historyDialog.getBoundingClientRect();
check(
  loadedBounds.width === loadingBounds.width &&
    loadedBounds.height === loadingBounds.height,
  "Thread History resized after loading"
);
check(
  historyResults.scrollHeight > historyResults.clientHeight &&
    historyResults.scrollWidth === historyResults.clientWidth,
  "Long Thread History results should scroll vertically, not horizontally"
);
/** @param {string} title - Thread title to find. */
const historyRow = (title) =>
  [
    ...document.querySelectorAll("#history-dialog[open] .agent-options button"),
  ].find((button) => button.textContent?.includes(title));
check(
  historyRow("Previous smoke Thread")?.querySelector(".history-time")
    ?.textContent === "now" &&
    historyRow("Previous smoke Thread")?.querySelector(".history-preview")
      ?.textContent === "You: Review the login cache" &&
    historyRow("Minutes ago")?.querySelector(".history-time")?.textContent ===
      "13min" &&
    historyRow("Hours ago")?.querySelector(".history-time")?.textContent ===
      "2h" &&
    historyRow("Hours ago")?.querySelector(".history-preview")?.textContent ===
      "Agent: Cache review complete" &&
    historyRow("Days ago")?.querySelector(".history-time")?.textContent ===
      "4d" &&
    historyRow("Older date")?.querySelector(".history-time")?.textContent ===
      new Date(Date.now() - 7 * 86_400_000).toLocaleDateString(),
  "Thread History omitted message previews or extension time labels"
);
check(
  historyDialog.querySelector(".history-count")?.textContent ===
    "10 shown · 20 loaded" && historyRow("Long History 5") === undefined,
  "Thread History did not limit the first view to 10 rows"
);
const scrollHistoryToEnd = () => {
  historyResults.scrollTop = historyResults.scrollHeight;
  historyResults.dispatchEvent(new Event("scroll", { bubbles: true }));
};
scrollHistoryToEnd();
await waitFor(
  () =>
    historyDialog.querySelector(".history-count")?.textContent ===
      "20 loaded" &&
    historyRow("Long History 14") !== undefined &&
    historyDialog.querySelector(".history-loading") === null,
  "Scrolling did not reveal the buffered results first"
);
scrollHistoryToEnd();
await waitFor(
  () =>
    historyDialog.querySelector(
      ".history-loading .thread-operation-spinner"
    ) !== null && historyRow("Previous smoke Thread") !== undefined,
  "Scrolling did not start loading more history while keeping the first page visible"
);
await waitFor(
  () =>
    historyDialog.querySelector(".history-count")?.textContent ===
      "29 loaded" && historyRow("Long History 23") !== undefined,
  "Thread History did not append the second page"
);
const previousThread = historyRow("Previous smoke Thread");
if (!(previousThread instanceof HTMLButtonElement)) {
  throw new Error("Previous Thread action missing");
}
previousThread.click();
const expectedTitle = `Previous smoke Thread ${"x".repeat(178)}`;
await waitFor(
  () =>
    (document.querySelector("#thread-title")?.textContent === expectedTitle &&
      document
        .querySelector("#transcript")
        ?.textContent?.includes("History 299") === true) ||
    document.querySelector(".thread-notice")?.textContent ===
      "Invalid Thread name",
  "Thread History did not reopen the selected session"
);
check(
  document.querySelector("#thread-title")?.textContent === expectedTitle &&
    document.querySelector(".thread-notice") === null,
  "Thread History did not reopen the session with a valid single-line title"
);
const reopenedClose = document.querySelector(".mac-thread #close-thread");
if (!(reopenedClose instanceof HTMLButtonElement)) {
  throw new Error("Reopened Thread Close action missing");
}
reopenedClose.click();
await waitFor(
  () => document.querySelector(".mac-thread") === null,
  "Reopened Thread did not close"
);
rowActions.click();
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions menu did not reopen"
);
const closeWorkspace = [
  ...document.querySelectorAll('.workspace-menu[role="menu"] button'),
].find((button) => button.textContent?.includes("Close Workspace"));
if (!(closeWorkspace instanceof HTMLButtonElement)) {
  throw new Error("Close Workspace action missing");
}
closeWorkspace.click();
await waitFor(
  () => document.querySelector("#navigator-list .workspace-row") === null,
  "Close Workspace did not remove the Workspace from the navigator"
);
const recoveryState = {
  badge: 0,
  permission: "checking",
  type: "state",
  view: "home",
};
if (
  !("receiveDiagnostic" in window) ||
  typeof window.receiveDiagnostic !== "function"
) {
  throw new Error("Host state receiver is missing");
}
Reflect.apply(window.receiveDiagnostic, window, [
  { ...recoveryState, host: "stopped", pid: null },
]);
await waitFor(
  () => document.querySelector(".host-recovery:modal") !== null,
  "Host disconnect did not block the app with a modal"
);
const recovery = document.querySelector(".host-recovery");
if (!(recovery instanceof HTMLDialogElement)) {
  throw new Error("Host recovery dialog is missing");
}
const cancel = new Event("cancel", { cancelable: true });
recovery.dispatchEvent(cancel);
check(
  cancel.defaultPrevented && recovery.open,
  "Host recovery modal can be dismissed"
);
Reflect.apply(window.receiveDiagnostic, window, [
  { ...recoveryState, host: "running", pid: 1 },
]);
await waitFor(
  () => document.querySelector(".host-recovery") === null,
  "Host recovery modal did not clear after reconnect"
);
