import type { SearchedPr } from "@better-review/shared";

import { createAssertions } from "./assertions";
import { mountAppFixture } from "./mount-app";

export async function testPrAuthorFilterInBrowser() {
  const { check, wait, result } = createAssertions(5000);
  const prs: SearchedPr[] = ["zoe", "Alice", "zoe"].map((login, index) => ({
    number: index + 1,
    headRefOid: "a".repeat(40),
    title: `Author filter fixture ${index + 1}`,
    url: `https://github.com/browser-fixture/isolated/pull/${index + 1}`,
    repository: { name: "isolated", nameWithOwner: "browser-fixture/isolated" },
    author: { login },
    createdAt: "2026-01-01T00:00:00Z",
    isDraft: false,
    myReviewState: null,
    isAuthor: false,
    reviewRequested: true,
    additions: 1,
    deletions: 1,
    ciStatus: null,
  }));
  await mountAppFixture({
    initialPath: "/",
    waitForFiles: false,
    procedures: {
      "prs.list": () => ({ prs, fetchedAt: Date.now() }),
      "prs.ciStatusBatch": () => ({ statuses: {} }),
      "prReview.automaticStatuses": () => ({}),
    },
  });
  const titles = () =>
    [...document.querySelectorAll<HTMLAnchorElement>('a[href*="prUrl="]')]
      .map((entry) => entry.textContent?.match(/Author filter fixture \d+/)?.[0])
      .filter(Boolean)
      .join(",");
  const select = () =>
    document.querySelector<HTMLSelectElement>('[aria-label="Filter by author"]')!;
  await wait(() => titles().split(",").length === 3, "All PRs must show without an author filter");
  check(
    [...select().options].map((option) => option.value).join(",") === ",Alice,zoe",
    "Author options must list each author once, sorted case-insensitively",
  );

  select().value = "zoe";
  select().dispatchEvent(new Event("change", { bubbles: true }));
  await wait(
    () => titles() === "Author filter fixture 1,Author filter fixture 3",
    "Author filter must keep only that author's PRs",
  );
  check(new URLSearchParams(location.search).get("author") === "zoe", "Author missing from URL");

  select().value = "";
  select().dispatchEvent(new Event("change", { bubbles: true }));
  await wait(() => titles().split(",").length === 3, "Clearing the author must show every PR");
  check(!new URLSearchParams(location.search).has("author"), "Cleared author stayed in URL");
  return result();
}
