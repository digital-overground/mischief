// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { WorkspaceDiscoveryCandidate } from "../../../shared/projects/workspace-inventory";
import { FindMyProjectsDialog } from "../../../shared/webview/find-my-projects-dialog";

const candidates: WorkspaceDiscoveryCandidate[] = [
  { lastUsedAt: 3, path: "/projects/alpha", projectRoot: "/projects/alpha" },
  { lastUsedAt: 8, path: "/projects", projectRoot: undefined },
  {
    lastUsedAt: 6,
    path: "/worktrees/alpha-old",
    projectRoot: "/projects/alpha",
  },
  {
    lastUsedAt: 10,
    path: "/worktrees/alpha-new",
    projectRoot: "/projects/alpha",
  },
  { lastUsedAt: 9, path: "/worktrees/beta-one", projectRoot: "/projects/beta" },
];

const showModal = function showModal(this: HTMLDialogElement): void {
  this.open = true;
};
const close = function close(this: HTMLDialogElement): void {
  this.open = false;
};

describe("Find my projects dialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperties(HTMLDialogElement.prototype, {
      close: { configurable: true, value: close },
      showModal: { configurable: true, value: showModal },
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  });

  const renderDialog = (
    onActivate: (path: string) => Promise<void>,
    onClose: () => void,
    rows = candidates
  ): void => {
    act(() => {
      root.render(
        <FindMyProjectsDialog
          candidates={rows}
          onActivate={onActivate}
          onClose={onClose}
        />
      );
    });
  };
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (entry) => entry.textContent === label
    );

  const clickAdd = async (): Promise<void> => {
    await act(async () => {
      button("Add selected")?.click();
      await Promise.resolve();
    });
  };

  test("groups Worktrees under Projects and activates only the checked rows", async () => {
    const activate = vi
      .fn<(path: string) => Promise<void>>()
      .mockResolvedValue();
    const onClose = vi.fn<() => void>();
    renderDialog(activate, onClose);

    expect(container.querySelector("dialog")?.open).toBeTruthy();
    expect(
      Array.from(
        container.querySelectorAll("h3, h4"),
        (heading) => heading.textContent
      )
    ).toStrictEqual(["Git Workspaces", "alpha", "beta", "Non-Git folders"]);
    const rows = [...container.querySelectorAll("label")];
    expect(
      rows.map((row) => [
        row.querySelector(".workspace-label")?.getAttribute("title"),
        row.querySelector("input")?.checked,
      ])
    ).toStrictEqual([
      ["/projects/alpha", false],
      ["/worktrees/alpha-new", true],
      ["/worktrees/alpha-old", true],
      ["/worktrees/beta-one", true],
      ["/projects", false],
    ]);
    act(() => {
      rows[2].querySelector("input")?.click();
    });
    await clickAdd();
    expect(activate.mock.calls).toStrictEqual([
      ["/worktrees/alpha-new"],
      ["/worktrees/beta-one"],
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  test("reports the failed folder and retries it without adding successful folders again", async () => {
    const activate = vi
      .fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("Folder no longer exists"))
      .mockResolvedValue();
    const onClose = vi.fn<() => void>();
    renderDialog(activate, onClose, candidates.slice(-2));

    await clickAdd();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "/worktrees/alpha-new: Folder no longer exists"
    );
    expect(container.querySelectorAll("input")).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    await clickAdd();
    expect(activate.mock.calls).toStrictEqual([
      ["/worktrees/alpha-new"],
      ["/worktrees/beta-one"],
      ["/worktrees/alpha-new"],
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  test("cancel adds nothing even when worktrees are preselected", () => {
    const activate = vi.fn<(path: string) => Promise<void>>();
    const onClose = vi.fn<() => void>();
    renderDialog(activate, onClose);
    act(() => {
      button("Cancel")?.click();
    });
    expect(activate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
