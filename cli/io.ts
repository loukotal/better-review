import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function readableToText(stream: NodeJS.ReadableStream | null): Promise<string> {
  if (!stream) return "";

  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readStdin(): Promise<string> {
  return await readableToText(process.stdin);
}

export async function readInput(file?: string): Promise<string> {
  if (file) {
    return await readFile(file, "utf8");
  }

  if (process.stdin.isTTY) {
    throw new Error("No input provided. Use stdin or --file.");
  }

  return await readStdin();
}

export async function openUrl(url: string): Promise<void> {
  const platform = process.platform;
  const command =
    platform === "darwin"
      ? ["open", url]
      : platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];

  const [executable, ...args] = command;
  if (!executable) {
    throw new Error(`Failed to open browser for ${url}`);
  }

  const child = spawn(executable, args, {
    stdio: "ignore",
  });

  const exitCode = await new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
  if (exitCode !== 0) {
    throw new Error(`Failed to open browser for ${url}`);
  }
}
