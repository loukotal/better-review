import { stat, readFile } from "node:fs/promises";
import path from "node:path";

// =============================================================================
// Static File Serving (Production)
// =============================================================================

export function resolveStaticFilePath(staticDir: string, urlPathname: string): string | null {
  // Treat the pathname as a URL path, normalize it, and ensure it stays within staticDir.
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }

  const normalized = path.posix.normalize(decoded);
  const rel = normalized.replace(/^\/+/, "");
  const abs = path.resolve(staticDir, rel);
  const staticDirWithSep = staticDir.endsWith(path.sep) ? staticDir : staticDir + path.sep;
  if (abs !== staticDir && !abs.startsWith(staticDirWithSep)) return null;
  return abs;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch (error) {
    if (error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function getContentType(filePath: string): string | undefined {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    case ".ico":
      return "image/x-icon";
    case ".wasm":
      return "application/wasm";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    case ".txt":
      return "text/plain; charset=utf-8";
    default:
      return undefined;
  }
}

async function fileResponse(filePath: string, headers: HeadersInit = {}): Promise<Response> {
  const responseHeaders = new Headers(headers);
  const contentType = getContentType(filePath);
  if (contentType && !responseHeaders.has("Content-Type")) {
    responseHeaders.set("Content-Type", contentType);
  }

  return new Response(await readFile(filePath), { headers: responseHeaders });
}

export async function serveStatic(staticDir: string, pathname: string): Promise<Response> {
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return new Response("Not Found", { status: 404 });
  }

  const resolved = resolveStaticFilePath(staticDir, pathname);
  if (resolved) {
    if (await fileExists(resolved)) {
      const cacheControl = pathname.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache";
      return fileResponse(resolved, { "Cache-Control": cacheControl });
    }
  }

  return fileResponse(path.join(staticDir, "index.html"), {
    "Content-Type": "text/html",
    "Cache-Control": "no-cache",
  });
}
