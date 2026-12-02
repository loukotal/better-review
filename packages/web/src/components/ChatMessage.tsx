import type { JSX } from "solid-js";

/** Speaker identity stays visible for saved turns and in-progress responses alike. */
export function ChatMessage(props: {
  role: "user" | "assistant";
  live?: boolean;
  children: JSX.Element;
}) {
  const isUser = () => props.role === "user";
  return (
    <section
      aria-label={
        isUser() ? "Your message" : props.live ? "Current assistant response" : "Assistant response"
      }
      class={
        isUser()
          ? "ml-auto w-fit min-w-0 max-w-[calc(100%-1rem)] space-y-2 rounded-lg border border-border bg-bg-elevated px-3 py-2.5 text-sm text-text"
          : "min-w-0 space-y-3 py-2"
      }
    >
      <div class="text-xs font-semibold text-text-muted">{isUser() ? "You" : "Agent"}</div>
      {props.children}
    </section>
  );
}
