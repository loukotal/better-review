import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applySafeMarkdownRenderer,
  marked,
  normalizeMalformedInlineCode,
  parseMarkdown,
} from "./markdown";

test("sanitizes dangerous markdown html", () => {
  const html = parseMarkdown('![x" onerror="alert(1)](https://example.com/x.png)');

  assert.match(html, /<img/);
  assert.doesNotMatch(html, /\sonerror="/);
  assert.match(html, /alt="x&quot; onerror=&quot;alert\(1\)"/);
});

test("sanitizes raw html blocks", () => {
  const html = parseMarkdown('<img src="x" onerror="alert(1)"><script>alert(1)</script>');

  assert.match(html, /&lt;img src="x" onerror="alert\(1\)"&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("rewrites GitHub asset links through the local proxy", () => {
  const assetId = "12345678-1234-1234-1234-123456789abc";
  const html = parseMarkdown(
    `![attachment](https://github.com/user-attachments/assets/${assetId})`,
  );

  assert.match(html, new RegExp(`/api/github-asset/${assetId}`));
});

test("normalizes multiline inline code wrappers", () => {
  const markdown = ".\n\n`\nen-CA.json\n`\n\n.\n\n`\nfr-CA.json\n`";

  assert.equal(normalizeMalformedInlineCode(markdown), ".\n\n`en-CA.json`\n\n.\n\n`fr-CA.json`");
});

test("does not link issue references inside HTML entities", () => {
  const html = parseMarkdown("why isn't this linked? #39", {
    owner: "better-review",
    repo: "better-review",
  });

  assert.match(html, /why isn&#39;t this linked\?/);
  assert.doesNotMatch(html, /&<a[^>]+>#39<\/a>;/);
  assert.match(html, /href="https:\/\/github\.com\/better-review\/better-review\/issues\/39"/);
});

test("adds restrained semantic highlighting to text call stacks", () => {
  const html = parseMarkdown(`\`\`\`text
Admin UI: Copy to clipboard
  -> admin.onBehalfReporting.getTsv({ reportId })
    -> onBehalfReportingTsvService.generate()
      -> list run records
\`\`\``);

  assert.match(html, /<pre class="markdown-flow">/);
  assert.match(html, /class="markdown-flow-arrow">-&gt;<\/span>/);
  assert.match(html, /class="markdown-flow-call">admin\.onBehalfReporting\.getTsv<\/span>/);
  assert.match(html, /class="markdown-flow-call">onBehalfReportingTsvService\.generate<\/span>/);
});

test("leaves ordinary text code blocks unaccented", () => {
  const html = parseMarkdown("```text\nfirst line\nsecond line\n```");

  assert.doesNotMatch(html, /markdown-flow/);
  assert.match(html, /<pre><code class="markdown-code-block language-text">/);
});

test("highlights added lines in plain-text tree diagrams", () => {
  const html = parseMarkdown(`\`\`\`text
db/
 └── pms.users_residency.sql
+    # expose deposit configuration
\`\`\``);

  assert.match(html, /markdown-flow-add/);
  assert.match(html, /\+    # expose deposit configuration/);
});

test("highlights inline code beginning with an added-line marker", () => {
  const html = parseMarkdown("`+    # expose deposit configuration`");

  assert.match(html, /<code class="markdown-inline-add">/);
});

test("highlights added lines in diff tree code blocks", () => {
  const html = parseMarkdown(`\`\`\`diff
 functions/src/
 ├── one-time-payments/
+│   # persist propertyUnitId
\`\`\``);

  assert.match(html, /<pre class="markdown-diff-tree">/);
  assert.match(html, /<span class="markdown-flow-line markdown-flow-add">/);
});

test("renders mermaid code blocks as themed SVG diagrams", () => {
  const html = parseMarkdown("```mermaid\ngraph LR\n  A[Plan] --> B[Review]\n```");

  assert.match(html, /<figure class="mermaid-diagram">/);
  assert.match(html, /<svg[^>]+/);
  assert.match(html, /var\(--color-accent-bright\)/);
  assert.doesNotMatch(html, /language-mermaid/);
});

test("falls back to escaped code for unsupported mermaid", () => {
  const html = parseMarkdown("```mermaid\nthis is not a diagram\n```");

  assert.match(html, /<pre><code class="markdown-code-block language-mermaid">/);
  assert.match(html, /this is not a diagram/);
});

test("escapes raw html inside link text", () => {
  const html = parseMarkdown("[<img src=x onerror=alert(1)>](https://example.com)");

  assert.doesNotMatch(html, /<img/);
  assert.match(
    html,
    /<a href="https:\/\/example\.com"[^>]*>&lt;img src=x onerror=alert\(1\)&gt;<\/a>/,
  );
});

test("escapes link text when the url is unsafe", () => {
  const html = parseMarkdown("[<img src=x onerror=alert(1)>](javascript:alert(1))");

  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<a\b/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("escapes video fallback text", () => {
  const html = parseMarkdown("![<img src=x onerror=alert(1)>](https://example.com/clip.mp4)");

  assert.match(html, /<video /);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a [^>]*>&lt;img src=x onerror=alert\(1\)&gt;<\/a><\/video>/);
});

test("keeps nested formatting in link text", () => {
  const html = parseMarkdown("[**bold** `code`](https://x)");

  assert.match(html, /<a href="https:\/\/x"[^>]*><strong>bold<\/strong> <code>code<\/code><\/a>/);
});

test("renders images inside links", () => {
  const html = parseMarkdown("[![shot](https://example.com/a.png)](https://example.com)");

  assert.match(
    html,
    /<a href="https:\/\/example\.com"[^>]*><img src="https:\/\/example\.com\/a\.png" alt="shot"/,
  );
});

test("escapes text that follows an inline raw-text tag", () => {
  const html = parseMarkdown("<kbd>hi <img src=x onerror=alert(1)//");

  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;kbd&gt;hi &lt;img src=x onerror=alert\(1\)\/\//);
});

test("embeds auto-linked media urls with query strings without double escaping", () => {
  const html = parseMarkdown("https://example.com/a.png?x=1&y=2");

  assert.match(html, /<img src="https:\/\/example\.com\/a\.png\?x=1&amp;y=2"/);
});

test("applySafeMarkdownRenderer escapes link text for standalone renderers", () => {
  const renderer = applySafeMarkdownRenderer(new marked.Renderer());
  const originalLink = renderer.link.bind(renderer);
  renderer.link = (token) => originalLink(token);
  const html = marked.parse(
    "[<img src=x onerror=alert(1)>](https://example.com) [**ok**](https://x) <kbd>a <img src=x onerror=1//",
    { async: false, renderer },
  ) as string;

  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<a href="https:\/\/x"[^>]*><strong>ok<\/strong><\/a>/);
});

test("renders safe inline sub/sup/br tags and strips html comments", () => {
  const html = parseMarkdown(
    "**<sub><sub>![P1 Badge](https://img.shields.io/badge/P1-orange?style=flat)</sub></sub>  Keep MFA**\n\nLine 1<br>Line 2\n\n<!-- codex-code-review-finding:v1 -->",
  );

  assert.match(html, /<strong><sub><sub><img[^>]+class="markdown-badge /);
  assert.match(html, /<\/sub><\/sub>/);
  assert.match(html, /Line 1<br \/>Line 2/);
  assert.doesNotMatch(html, /codex-code-review-finding/);
  assert.doesNotMatch(html, /&lt;sub&gt;/);
});

test("escapes inline tags that carry attributes", () => {
  const html = parseMarkdown('<sub onclick="alert(1)">bad</sub><sup style="color:red">x</sup>');

  assert.doesNotMatch(html, /<sub\b/i);
  assert.doesNotMatch(html, /<sup\b/i);
  assert.match(html, /&lt;sub onclick="alert\(1\)"&gt;/);
  assert.match(html, /&lt;sup style="color:red"&gt;/);
});

test("renders pasted GitHub HTML img tags safely through the asset proxy", () => {
  const assetId = "12345678-1234-1234-1234-123456789abc";
  const html = parseMarkdown(
    `<img width="619" height="372" alt="image" src="https://github.com/user-attachments/assets/${assetId}" />`,
  );

  assert.match(
    html,
    new RegExp(`<img src="/api/github-asset/${assetId}" alt="image" width="619" height="372"`),
  );
  assert.doesNotMatch(html, /&lt;img/);
});

test("renders consecutive pasted HTML img tags in one block", () => {
  const id1 = "12345678-1234-1234-1234-123456789abc";
  const id2 = "12345678-1234-1234-1234-123456789abd";
  const html = parseMarkdown(
    `<img width="619" height="372" alt="before" src="https://github.com/user-attachments/assets/${id1}" />\n<img width="400" height="200" alt="after" src="https://github.com/user-attachments/assets/${id2}" />`,
  );

  assert.match(html, new RegExp(`/api/github-asset/${id1}`));
  assert.match(html, new RegExp(`/api/github-asset/${id2}`));
});

test("escapes HTML img tags with disallowed attributes or unsafe urls", () => {
  const withEvent = parseMarkdown(
    '<img src="https://example.com/a.png" onerror="alert(1)" width="100" />',
  );
  const withJsUrl = parseMarkdown('<img src="javascript:alert(1)" alt="x" />');

  assert.doesNotMatch(withEvent, /<img\b/i);
  assert.match(withEvent, /&lt;img src="https:\/\/example\.com\/a\.png" onerror="alert\(1\)"/);
  assert.doesNotMatch(withJsUrl, /<img\b/i);
  assert.match(withJsUrl, /&lt;img src="javascript:alert\(1\)"/);
});
