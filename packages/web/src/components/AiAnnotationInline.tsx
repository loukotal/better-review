import { type Component, For, createMemo, createSignal, Show } from "solid-js";
import { render } from "solid-js/web";

import { Button, IconButton } from "../design-system";
import { formatAnnotationForClipboard } from "../utils/formatAnnotationForClipboard";
import type { Annotation, AnnotationSeverity } from "../utils/parseReviewTokens";
import { FileLink } from "./FileLink";

export interface AiAnnotationInlineProps {
  annotation: Annotation;
  onDismiss?: (annotationId: string) => void;
  onCreateComment?: (annotation: Annotation) => void;
  onAsk?: (annotation: Annotation) => void;
  onNavigate?: (file: string, line?: number) => void;
}

type MessagePart = { type: "text"; text: string } | { type: "file"; file: string; line?: number };

const severityConfig: Record<
  AnnotationSeverity,
  {
    surface: string;
    iconColor: string;
    label: string;
  }
> = {
  info: {
    surface: "border-info/35 bg-info/10",
    iconColor: "text-info",
    label: "Info",
  },
  warning: {
    surface: "border-warning/35 bg-warning/10",
    iconColor: "text-warning",
    label: "Warning",
  },
  critical: {
    surface: "border-error/40 bg-error/10",
    iconColor: "text-error",
    label: "Critical",
  },
  error: {
    surface: "border-error/40 bg-error/10",
    iconColor: "text-error",
    label: "Error",
  },
};

function SparklesIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M7.53 1.282a.5.5 0 0 1 .94 0l.478 1.306a7.5 7.5 0 0 0 4.464 4.464l1.305.478a.5.5 0 0 1 0 .94l-1.305.478a7.5 7.5 0 0 0-4.464 4.464l-.478 1.305a.5.5 0 0 1-.94 0l-.478-1.305a7.5 7.5 0 0 0-4.464-4.464L1.282 8.47a.5.5 0 0 1 0-.94l1.306-.478a7.5 7.5 0 0 0 4.464-4.464L7.53 1.282Z" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z" />
      <path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z" />
    </svg>
  );
}

function CommentIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z" />
    </svg>
  );
}

function DismissIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z" />
    </svg>
  );
}

function SeverityIcon(props: { severity: AnnotationSeverity }) {
  if (props.severity === "info") {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8zm6.5-.25A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75zM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2z" />
      </svg>
    );
  }
  if (props.severity === "warning") {
    return (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
        <path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575L6.457 1.047zM8 5a.75.75 0 0 0-.75.75v2.5a.75.75 0 0 0 1.5 0v-2.5A.75.75 0 0 0 8 5zm1 6a1 1 0 1 0-2 0 1 1 0 0 0 2 0z" />
      </svg>
    );
  }
  // critical / error
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
      <path d="M2.343 13.657A8 8 0 1 1 13.657 2.343 8 8 0 0 1 2.343 13.657zM6.03 4.97a.751.751 0 0 0-1.042.018.751.751 0 0 0-.018 1.042L6.94 8 4.97 9.97a.749.749 0 0 0 .326 1.275.749.749 0 0 0 .734-.215L8 9.06l1.97 1.97a.749.749 0 0 0 1.275-.326.749.749 0 0 0-.215-.734L9.06 8l1.97-1.97a.749.749 0 0 0-.326-1.275.749.749 0 0 0-.734.215L8 6.94 6.03 4.97z" />
    </svg>
  );
}

/**
 * Inline AI annotation displayed in the diff view.
 * Severity-tinted card on an opaque UI surface, independent of the code theme.
 */
export const AiAnnotationInline: Component<AiAnnotationInlineProps> = (props) => {
  const [copied, setCopied] = createSignal(false);
  const config = () => severityConfig[props.annotation.severity];
  const parsedMessage = createMemo<MessagePart[]>(() => {
    const pattern = /\[\[file:([^\]:\s]+)(?::(\d+))?\]\]/g;
    const parts: MessagePart[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(props.annotation.message)) !== null) {
      if (match.index > lastIndex) {
        parts.push({ type: "text", text: props.annotation.message.slice(lastIndex, match.index) });
      }

      parts.push({
        type: "file",
        file: match[1],
        line: match[2] ? parseInt(match[2], 10) : undefined,
      });
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < props.annotation.message.length) {
      parts.push({ type: "text", text: props.annotation.message.slice(lastIndex) });
    }

    return parts.length > 0 ? parts : [{ type: "text", text: props.annotation.message }];
  });

  const handleCopy = async () => {
    await navigator.clipboard.writeText(formatAnnotationForClipboard(props.annotation));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDismiss = () => {
    props.onDismiss?.(props.annotation.id);
  };

  const handleCreateComment = () => {
    props.onCreateComment?.(props.annotation);
  };

  return (
    <div
      class={`rounded-md bg-bg-surface text-text ${props.onCreateComment ? "cursor-pointer" : ""}`}
      role={props.onCreateComment ? "button" : undefined}
      tabIndex={props.onCreateComment ? 0 : undefined}
      aria-label={
        props.onCreateComment
          ? `Prepare comment for ${props.annotation.file}:${props.annotation.line}`
          : undefined
      }
      onClick={(event) => {
        if (!(event.target as Element).closest("button,a") && !window.getSelection()?.toString())
          handleCreateComment();
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          handleCreateComment();
        }
      }}
    >
      <div class={`relative rounded-md border ${config().surface} px-3.5 py-3 font-sans`}>
        {/* Header row */}
        <div class="flex flex-wrap items-center gap-2 mb-3">
          {/* Severity indicator */}
          <span class={`inline-flex items-center gap-1 ${config().iconColor}`}>
            <SeverityIcon severity={props.annotation.severity} />
            <span class="text-sm font-semibold">{config().label}</span>
          </span>

          {/* Line number */}
          <span class="text-xs text-text-faint font-mono">L{props.annotation.line}</span>
          <span class="inline-flex items-center gap-1 text-text-muted text-xs">
            <SparklesIcon />
            <span>AI</span>
          </span>

          <div class="ml-auto flex items-center gap-1">
            <IconButton
              label={copied() ? "Copied finding" : "Copy finding"}
              onClick={(event) => {
                event.stopPropagation();
                void handleCopy();
              }}
            >
              {copied() ? <CheckIcon /> : <CopyIcon />}
            </IconButton>
            <Show when={props.onAsk}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                title="Ask the review assistant about this finding"
                onClick={(event) => {
                  event.stopPropagation();
                  props.onAsk?.(props.annotation);
                }}
              >
                Ask
              </Button>
            </Show>
            <Show when={props.onCreateComment}>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={(event) => {
                  event.stopPropagation();
                  handleCreateComment();
                }}
                title="Create PR comment from this suggestion"
              >
                <CommentIcon /> Comment
              </Button>
            </Show>
            <Show when={props.onDismiss}>
              <IconButton
                label="Dismiss annotation"
                onClick={(event) => {
                  event.stopPropagation();
                  handleDismiss();
                }}
              >
                <DismissIcon />
              </IconButton>
            </Show>
          </div>
        </div>

        {/* Message */}
        <p class="text-sm text-text leading-relaxed m-0 whitespace-pre-wrap wrap-break-word">
          <For each={parsedMessage()}>
            {(part) =>
              part.type === "text" ? (
                part.text
              ) : props.onNavigate ? (
                <FileLink file={part.file} line={part.line} onClick={props.onNavigate} />
              ) : (
                `${part.file}${part.line ? `:${part.line}` : ""}`
              )
            }
          </For>
        </p>
      </div>
    </div>
  );
};

/**
 * Render AiAnnotationInline into a DOM element. Returns dispose function.
 */
export function renderAiAnnotation(
  container: HTMLElement,
  props: AiAnnotationInlineProps,
): () => void {
  return render(() => <AiAnnotationInline {...props} />, container);
}
