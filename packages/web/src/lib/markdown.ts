import { renderMermaidSVG } from "beautiful-mermaid";
import { marked, type Renderer, type Tokens } from "marked";

import { extractGitHubAssetId, toGitHubAssetProxyPath } from "@better-review/shared/github-asset";

// Configure marked with syntax highlighting for fenced code blocks
marked.setOptions({
  gfm: true,
  breaks: true,
});

// Media URL patterns - GitHub user-attachments can be images OR videos
const GITHUB_ASSET_URL = /github\.com\/user-attachments\/assets\//;
const GITHUBUSERCONTENT_URL = /githubusercontent\.com\//;

// Known image extensions
const IMAGE_EXTENSIONS = /\.(png|jpg|jpeg|gif|webp|svg|bmp|ico)(\?|$)/i;
// Known video extensions
const VIDEO_EXTENSIONS = /\.(mp4|webm|mov|avi|mkv|m4v|ogv)(\?|$)/i;
const BADGE_IMAGE_URL = /^https?:\/\/(?:img\.shields\.io|badgen\.net|badge\.fury\.io)\//i;
const SAFE_INLINE_HTML_TAG = /^<\/?(?:sub|sup|small|del|s|ins|u)>$/i;
const SAFE_BR_TAG = /^<br\s*\/?>$/i;
const HTML_COMMENT = /^<!--(?:(?!-->)[\s\S])*-->$/;
const SAFE_IMG_TAG = /^<img\s+([^>]+?)\s*\/?>$/i;
const SAFE_IMG_ATTRS = new Set(["src", "alt", "title", "width", "height"]);
const HTML_ATTR_PATTERN =
  /\s*([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/y;

// Convert GitHub asset URL to use our proxy (to bypass CORS/ORB)
function proxyGitHubAssetUrl(url: string): string {
  const assetId = extractGitHubAssetId(url);
  if (assetId) return toGitHubAssetProxyPath(assetId) ?? url;
  return url;
}

function isSafeUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;

  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:"
    );
  } catch {
    return false;
  }
}

function getSafeUrl(url: string): string | null {
  return isSafeUrl(url) ? url : null;
}

export function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function normalizeMalformedInlineCode(text: string): string {
  return text.replace(
    /(^|\n)([ \t]*[-*•]\s*)?`\s*\n([^\n`][^\n]*?)\n[ \t]*`(?=\n|$)/g,
    (_match, prefix: string, bullet: string | undefined, content: string) => {
      const trimmed = content.trim();
      return `${prefix}${bullet ?? ""}\`${trimmed}\``;
    },
  );
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeHtmlAttribute(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;");
}

function getLanguageClass(lang: string | undefined): string {
  const normalized = (lang ?? "text").toLowerCase().replace(/[^a-z0-9-]/g, "");
  return normalized.length > 0 ? ` language-${normalized}` : "";
}

function isMermaidLanguage(lang: string | undefined): boolean {
  return (lang ?? "").trim().toLowerCase().split(/\s+/, 1)[0] === "mermaid";
}

export function renderMermaidCodeBlock(text: string): string | null {
  try {
    const svg = renderMermaidSVG(text, {
      bg: "var(--color-bg-surface)",
      fg: "var(--color-text)",
      line: "var(--color-text-muted)",
      accent: "var(--color-accent-bright)",
      muted: "var(--color-text-muted)",
      surface: "var(--color-bg-elevated)",
      border: "var(--color-border)",
      font: "var(--font-sans)",
      transparent: true,
    });
    return `<figure class="mermaid-diagram">${svg}</figure>`;
  } catch {
    return null;
  }
}

function isTextFlowBlock(text: string, lang: string | undefined): boolean {
  const normalizedLang = (lang ?? "text").toLowerCase().trim();
  const lines = text.split("\n");
  const addedLines = lines.filter((line) => /^\s*\+(?!\+)/.test(line)).length;

  if (normalizedLang === "diff") return addedLines > 0;
  if (!["", "text", "txt", "plaintext"].includes(normalizedLang)) return false;

  const arrowCount = text.match(/(?:->|→)/g)?.length ?? 0;
  const arrowLedLines = lines.filter((line) => /^\s*(?:->|→)/.test(line)).length;
  return (arrowCount >= 3 && arrowLedLines >= 2) || addedLines > 0;
}

function renderTextFlow(text: string): string {
  const tokenPattern = /(?:->|→)|(?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*(?=\()/g;

  return text
    .split("\n")
    .map((line) => {
      let cursor = 0;
      let html = "";

      for (const match of line.matchAll(tokenPattern)) {
        const index = match.index ?? 0;
        const token = match[0];
        html += escapeHtmlText(line.slice(cursor, index));
        html +=
          token === "->" || token === "→"
            ? `<span class="markdown-flow-arrow">${escapeHtmlText(token)}</span>`
            : `<span class="markdown-flow-call">${escapeHtmlText(token)}</span>`;
        cursor = index + token.length;
      }

      const lineClass = /^\s*\+(?!\+)/.test(line)
        ? "markdown-flow-line markdown-flow-add"
        : "markdown-flow-line";
      return `<span class="${lineClass}">${html}${escapeHtmlText(line.slice(cursor))}</span>`;
    })
    .join("\n");
}

export function renderSemanticTextCodeBlock(text: string, lang: string | undefined): string | null {
  if (!isTextFlowBlock(text, lang)) return null;
  const blockClass =
    (lang ?? "").toLowerCase().trim() === "diff" ? "markdown-diff-tree" : "markdown-flow";
  return `<pre class="${blockClass}"><code class="markdown-code-block${getLanguageClass(lang)}">${renderTextFlow(text)}</code></pre>`;
}

function renderSafeImageTag(
  href: string,
  options: { alt?: string; title?: string | null; width?: string; height?: string } = {},
): string {
  const safeHref = getSafeUrl(href);
  if (!safeHref) {
    return `<span>${escapeHtmlText(options.alt || href)}</span>`;
  }

  const titleAttr = options.title ? ` title="${escapeHtmlAttribute(options.title)}"` : "";
  const widthAttr = options.width ? ` width="${escapeHtmlAttribute(options.width)}"` : "";
  const heightAttr = options.height ? ` height="${escapeHtmlAttribute(options.height)}"` : "";
  const baseClasses = "max-w-full h-auto rounded border border-border my-2";
  const escapedText = escapeHtmlAttribute(options.alt || "image");

  // Use proxy for GitHub assets to bypass CORS/ORB
  const srcUrl = proxyGitHubAssetUrl(safeHref);
  const escapedSrcUrl = escapeHtmlAttribute(srcUrl);

  // Check if this is actually a video
  if (VIDEO_EXTENSIONS.test(safeHref)) {
    return `<video src="${escapedSrcUrl}" controls class="${baseClasses} max-h-[400px]"${titleAttr}><a href="${escapedSrcUrl}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(options.alt || "View video")}</a></video>`;
  }

  if (BADGE_IMAGE_URL.test(safeHref)) {
    return `<img src="${escapedSrcUrl}" alt="${escapedText}"${titleAttr}${widthAttr}${heightAttr} class="markdown-badge inline-block align-middle max-h-5 rounded-xs" loading="lazy" />`;
  }

  return `<img src="${escapedSrcUrl}" alt="${escapedText}"${titleAttr}${widthAttr}${heightAttr} class="${baseClasses}" loading="lazy" />`;
}

function renderSafeImage({ href, title, text }: Tokens.Image): string {
  return renderSafeImageTag(href, { alt: text, title });
}

function renderSafeHtmlImgTag(tag: string): string | null {
  const match = SAFE_IMG_TAG.exec(tag);
  if (!match) return null;

  const attrSource = match[1]!;
  const attrs: Record<string, string> = {};
  HTML_ATTR_PATTERN.lastIndex = 0;

  while (HTML_ATTR_PATTERN.lastIndex < attrSource.length) {
    const attrMatch = HTML_ATTR_PATTERN.exec(attrSource);
    if (!attrMatch) return null;
    const name = attrMatch[1]!.toLowerCase();
    if (!SAFE_IMG_ATTRS.has(name) || name in attrs) return null;
    attrs[name] = decodeHtmlEntities(attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "");
  }

  const src = attrs.src?.trim();
  if (!src || !/^https?:\/\//i.test(src) || !getSafeUrl(src)) return null;
  if (attrs.width !== undefined && !/^\d+$/.test(attrs.width)) return null;
  if (attrs.height !== undefined && !/^\d+$/.test(attrs.height)) return null;

  return renderSafeImageTag(src, {
    alt: attrs.alt,
    title: attrs.title,
    width: attrs.width,
    height: attrs.height,
  });
}

// `text` is the raw markdown source of the link label, so never interpolate it.
// Render the label tokens through the (safe) inline renderer instead, which keeps
// nested formatting while escaping raw HTML via renderSafeHtml.
function renderSafeLink(this: Renderer, { href, title, text, tokens }: Tokens.Link): string {
  const label = tokens ? this.parser.parseInline(tokens) : escapeHtmlText(text);
  const safeHref = getSafeUrl(href);
  if (!safeHref) return label;

  const escapedHref = escapeHtmlAttribute(safeHref);
  const titleAttr = title ? ` title="${escapeHtmlAttribute(title)}"` : "";
  const isExternal = /^https?:\/\//i.test(safeHref);
  const targetAttrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
  return `<a href="${escapedHref}"${titleAttr}${targetAttrs}>${label}</a>`;
}

function renderSafeHtmlToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (HTML_COMMENT.test(trimmed)) return "";
  if (SAFE_BR_TAG.test(trimmed)) return "<br />";
  if (SAFE_INLINE_HTML_TAG.test(trimmed)) return trimmed.toLowerCase();
  const safeImg = renderSafeHtmlImgTag(trimmed);
  if (safeImg) return safeImg;
  return escapeHtmlText(raw);
}

function renderSafeHtml(token: Tokens.HTML | Tokens.Tag): string {
  if (HTML_COMMENT.test(token.text.trim())) return "";
  if (!token.text.includes("\n")) return renderSafeHtmlToken(token.text);
  return token.text
    .split("\n")
    .map((line) => renderSafeHtmlToken(line))
    .join("\n");
}

// marked marks text that follows an inline <pre>/<code>/<kbd>/<script> tag as
// pre-escaped and would emit it verbatim. Those tags are escaped by renderSafeHtml,
// so their contents must be escaped too.
function renderSafeText(this: Renderer, token: Tokens.Text | Tokens.Escape): string {
  if ("escaped" in token && token.escaped) return escapeHtmlText(token.text);
  return defaultTextRenderer.call(this, token);
}

function renderCodeSpan(token: Tokens.Codespan): string {
  const addedClass = /^\s*\+(?!\+)/.test(token.text) ? ' class="markdown-inline-add"' : "";
  return `<code${addedClass}>${escapeHtmlText(token.text)}</code>`;
}

const defaultTextRenderer = marked.Renderer.prototype.text;

export function applySafeMarkdownRenderer(renderer: Renderer): Renderer {
  renderer.text = renderSafeText;
  renderer.link = renderSafeLink;
  renderer.image = renderSafeImage;
  renderer.html = renderSafeHtml;
  renderer.codespan = renderCodeSpan;
  return renderer;
}

// Custom renderer for code blocks with safe image/link/html handling
const renderer = applySafeMarkdownRenderer(new marked.Renderer());

renderer.code = ({ text, lang }) => {
  if (isMermaidLanguage(lang)) {
    const diagram = renderMermaidCodeBlock(text);
    if (diagram) return diagram;
  }

  const semanticText = renderSemanticTextCodeBlock(text, lang);
  if (semanticText) return semanticText;

  return `<pre><code class="markdown-code-block${getLanguageClass(lang)}">${escapeHtmlText(text)}</code></pre>`;
};

marked.use({ renderer });

// GitHub reference patterns
const GITHUB_USER_MENTION = /@([a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)/g;
// Marked encodes characters such as apostrophes as numeric HTML entities (&#39;).
// Do not treat the numeric portion of an entity as a GitHub issue reference.
const GITHUB_ISSUE_REF = /(?<!&)#(\d+)/g;
const GITHUB_CROSS_REPO_REF = /([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)#(\d+)/g;

interface GitHubContext {
  owner: string;
  repo: string;
}

// Process GitHub-specific references in text content only (not inside HTML tags or link text)
function processGitHubRefs(html: string, ctx: GitHubContext | null): string {
  const baseUrl = "https://github.com";

  // Split HTML into tags and text content to avoid processing URLs in attributes
  // This regex matches HTML tags (including their attributes)
  const parts = html.split(/(<[^>]+>)/);

  // Track nesting depth inside links and generated diagrams so we don't inject links into either.
  let insideAnchor = 0;
  let insideMermaid = 0;

  const processedParts = parts.map((part) => {
    // If this is an HTML tag, track <a> nesting but don't modify it
    if (part.startsWith("<")) {
      if (/^<a[\s>]/i.test(part)) {
        insideAnchor++;
      } else if (/^<\/a>/i.test(part)) {
        insideAnchor = Math.max(0, insideAnchor - 1);
      } else if (/^<figure\b[^>]*class="[^"]*\bmermaid-diagram\b/i.test(part)) {
        insideMermaid++;
      } else if (/^<\/figure>/i.test(part) && insideMermaid > 0) {
        insideMermaid--;
      }
      return part;
    }

    // Skip text content that's inside a link or generated SVG diagram.
    if (insideAnchor > 0 || insideMermaid > 0) {
      return part;
    }

    // This is text content outside links, process GitHub refs
    let text = part;

    // Process cross-repo references first (before simple #123 refs)
    text = text.replace(GITHUB_CROSS_REPO_REF, (match, repo, number) => {
      return `<a href="${baseUrl}/${repo}/issues/${number}" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">${match}</a>`;
    });

    // Process @mentions
    text = text.replace(GITHUB_USER_MENTION, (_match, username) => {
      return `<a href="${baseUrl}/${username}" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">@${username}</a>`;
    });

    // Process #123 issue refs (only with context)
    if (ctx) {
      const repoPath = `${encodeURIComponent(ctx.owner)}/${encodeURIComponent(ctx.repo)}`;
      text = text.replace(GITHUB_ISSUE_REF, (_match, number) => {
        return `<a href="${baseUrl}/${repoPath}/issues/${number}" target="_blank" rel="noopener noreferrer" class="text-accent hover:underline">#${number}</a>`;
      });

      // Process commit SHAs (only with context)
      // Negative lookbehind to avoid matching hex inside HTML entities like &#39;
      const COMMIT_SHA_SAFE = /(?<!&#)\b([a-f0-9]{7,40})\b/g;
      text = text.replace(COMMIT_SHA_SAFE, (match, sha) => {
        // Only process if it looks like a commit SHA (hex chars only, reasonable length)
        if (sha.length >= 7 && sha.length <= 40) {
          const shortSha = sha.slice(0, 7);
          return `<a href="${baseUrl}/${repoPath}/commit/${sha}" target="_blank" rel="noopener noreferrer" class="font-mono text-accent hover:underline">${shortSha}</a>`;
        }
        return match;
      });
    }

    return text;
  });

  return processedParts.join("");
}

function getMediaType(url: string): "image" | "video" | "unknown" {
  if (IMAGE_EXTENSIONS.test(url)) return "image";
  if (VIDEO_EXTENSIONS.test(url)) return "video";
  // GitHub assets without extension - we can't know, so return unknown
  if (GITHUB_ASSET_URL.test(url) || GITHUBUSERCONTENT_URL.test(url)) return "unknown";
  return "image"; // Default to image for other URLs with image-like patterns
}

function isMediaUrl(url: string): boolean {
  return (
    GITHUB_ASSET_URL.test(url) ||
    GITHUBUSERCONTENT_URL.test(url) ||
    IMAGE_EXTENSIONS.test(url) ||
    VIDEO_EXTENSIONS.test(url)
  );
}

// Create media element HTML - uses a smart approach for unknown types
function createMediaElement(url: string): string {
  const safeUrl = getSafeUrl(url);
  if (!safeUrl) {
    return `<span>${escapeHtmlText(url)}</span>`;
  }

  const mediaType = getMediaType(safeUrl);
  const baseClasses = "max-w-full h-auto rounded border border-border my-2";

  // Use proxy for GitHub assets to bypass CORS/ORB
  const srcUrl = proxyGitHubAssetUrl(safeUrl);

  if (mediaType === "video") {
    return `<video src="${escapeHtmlAttribute(srcUrl)}" controls class="${baseClasses} max-h-[400px]"><a href="${escapeHtmlAttribute(srcUrl)}" target="_blank" rel="noopener noreferrer">View video</a></video>`;
  }

  if (mediaType === "image") {
    return `<img src="${escapeHtmlAttribute(srcUrl)}" alt="image" class="${baseClasses}" loading="lazy" />`;
  }

  return `<a href="${escapeHtmlAttribute(srcUrl)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-2 px-3 py-2 text-sm text-accent hover:underline bg-bg-elevated border border-border rounded my-2">View attachment</a>`;
}

// Convert links that point to media into actual media elements
function convertMediaLinksToMedia(html: string): string {
  // Match <a> tags where href equals the link text (auto-linked URLs) and href is a media URL
  // Pattern: <a href="URL">URL</a> where both URLs are the same
  return html.replace(/<a\s+href="([^"]+)"[^>]*>([^<]+)<\/a>/g, (match, href, text) => {
    // Both captures are HTML-escaped; compare and rebuild from the decoded URL so
    // createMediaElement's own escaping is not applied twice.
    const url = decodeHtmlEntities(href);
    // Only convert if the link text matches the href (auto-linked URL) and it's a media URL
    if (url === decodeHtmlEntities(text) && isMediaUrl(url)) {
      return createMediaElement(url);
    }
    return match;
  });
}

// Parse markdown with GitHub extensions
export function parseMarkdown(text: string, context?: GitHubContext | null): string {
  const normalizedText = normalizeMalformedInlineCode(text);
  // First parse with marked
  let html = marked.parse(normalizedText, { async: false }) as string;

  // Convert auto-linked media URLs to actual media elements (images/videos)
  html = convertMediaLinksToMedia(html);

  // Then process GitHub-specific references
  html = processGitHubRefs(html, context ?? null);

  return html;
}

// Re-export marked for cases where we don't need GitHub extensions
export { marked };
