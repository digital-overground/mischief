/* oxlint-disable no-await-in-loop, promise/avoid-new -- WKWebView smoke checks wait for React and Host messages. */
/**
 * @param {() => boolean} predicate Condition to wait for.
 * @param {string} label Failure description.
 */
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 30);
    });
  }
  throw new Error(`${label}: ${document.body.textContent?.slice(0, 600)}`);
};
/** @param {string} selector Selector for the action. */
const click = (selector) => {
  const target = document.querySelector(selector);
  if (!(target instanceof HTMLElement)) {
    throw new Error(`Missing ${selector}`);
  }
  target.click();
};

await waitFor(
  () =>
    document
      .querySelector("#navigator-list .workspace-row .workspace-label .name")
      ?.textContent?.trim() === "main",
  "Primary Workspace did not show its branch"
);
click('#navigator-list .workspace-row [aria-label="Workspace actions"]');
await waitFor(
  () => document.querySelector('.workspace-menu[role="menu"]') !== null,
  "Workspace actions did not open"
);
const add = [
  ...document.querySelectorAll('.workspace-menu[role="menu"] button'),
].find((button) => button.textContent?.includes("Add Workspace"));
if (!(add instanceof HTMLButtonElement)) {
  throw new Error("Add Workspace action missing");
}
add.click();
await waitFor(
  () => document.querySelector(".project-flow[open] input") !== null,
  "Workspace name picker did not open"
);
const input = document.querySelector(".project-flow[open] input");
if (!(input instanceof HTMLInputElement)) {
  throw new Error("Workspace name field missing");
}
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
  input,
  "smoke-branch"
);
input.dispatchEvent(new Event("input", { bubbles: true }));
click(".project-flow[open] button[type=submit]");
await waitFor(
  () => document.querySelector("#new-workspace-dialog[open]") !== null,
  "Workspace review did not open"
);
if (document.querySelector(".project-flow[open]") !== null) {
  throw new Error("Workspace name picker remained open behind review");
}
const review = document.querySelector("#new-workspace-dialog[open]");
if (review?.textContent?.includes("smoke-branch") !== true) {
  throw new Error("Workspace review omitted branch");
}
review.querySelector("details")?.setAttribute("open", "");
const search = review.querySelector(
  'input[aria-label="Search other ignored items"]'
);
if (!(search instanceof HTMLInputElement)) {
  throw new Error("Ignored files search missing");
}
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
  search,
  "eed*"
);
search.dispatchEvent(new Event("input", { bubbles: true }));
await waitFor(
  () => review.querySelectorAll("details input[type=checkbox]").length === 1,
  "Search did not filter ignored files"
);
const copy = review.querySelector("details input[type=checkbox]");
if (
  !(copy instanceof HTMLInputElement) ||
  copy.checked ||
  copy.parentElement?.textContent?.includes("seed.txt") !== true
) {
  throw new Error("The matching ignored file must be unchecked by default");
}
copy.click();
click("#new-workspace-dialog[open] .project-setup-actions .primary");
await waitFor(
  () =>
    [...document.querySelectorAll("#navigator-list .workspace-branch")].some(
      (row) => row.textContent?.trim() === "smoke-branch"
    ),
  "Created Workspace did not appear with its Git branch"
);
