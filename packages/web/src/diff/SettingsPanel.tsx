import { createSignal, For, Show, type JSX } from "solid-js";

import { Button, Field, Popover, Select, SegmentedControl, TextInput } from "../design-system";
import { GearIcon } from "../icons/gear-icon";
import { loadLocalMonospaceFonts, type LocalFontWindow } from "../lib/local-fonts";
import {
  type DiffSettings,
  type DiffTheme,
  type LineDiffType,
  type FontFamily,
  type AccentColor,
  FONT_LABELS,
  THEME_LABELS,
  LINE_DIFF_LABELS,
  ACCENT_LABELS,
} from "./types";
interface SettingsPanelProps {
  children?: JSX.Element;
  settings: DiffSettings;
  onChange: (settings: DiffSettings) => void;
}
export function SettingsPanel(props: SettingsPanelProps) {
  const [localFonts, setLocalFonts] = createSignal<string[]>([]);
  const [loadingFonts, setLoadingFonts] = createSignal(false);
  const [fontMessage, setFontMessage] = createSignal("");
  const [customFont, setCustomFont] = createSignal("");
  const selectedLocalFont = () =>
    props.settings.fontFamily.startsWith("local:") ? props.settings.fontFamily.slice(6) : "";
  const installedFonts = () =>
    [...new Set([...localFonts(), ...(selectedLocalFont() ? [selectedLocalFont()] : [])])].sort(
      (a, b) => a.localeCompare(b),
    );
  const loadFonts = async () => {
    setLoadingFonts(true);
    setFontMessage("");
    try {
      const fonts = await loadLocalMonospaceFonts(window as LocalFontWindow);
      setLocalFonts(fonts);
      if (!fonts.length)
        setFontMessage("No installed monospace fonts found. You can enter a font name below.");
    } catch {
      setFontMessage(
        "Could not access local fonts. Allow font access in your browser, or enter a font name below.",
      );
    } finally {
      setLoadingFonts(false);
    }
  };
  const update = <K extends keyof DiffSettings>(key: K, value: DiffSettings[K]) =>
    props.onChange({ ...props.settings, [key]: value });
  return (
    <Popover label="Diff settings" trigger={<GearIcon size={16} />}>
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-1.5">
          <span class="text-xs font-medium text-text-muted">Layout</span>
          <SegmentedControl
            label="Diff layout"
            value={props.settings.diffStyle}
            onChange={(value) => update("diffStyle", value)}
            options={[
              { value: "split", label: "Split" },
              { value: "unified", label: "Unified" },
            ]}
          />
        </div>
        <Field label="Code theme">
          {(id) => (
            <Select
              id={id}
              compact
              value={props.settings.theme}
              onChange={(e) => update("theme", e.currentTarget.value as DiffTheme)}
            >
              <For each={Object.entries(THEME_LABELS)}>
                {([value, label]) => <option value={value}>{label}</option>}
              </For>
            </Select>
          )}
        </Field>
        <Field label="Change highlighting">
          {(id) => (
            <Select
              id={id}
              compact
              value={props.settings.lineDiffType}
              onChange={(e) => update("lineDiffType", e.currentTarget.value as LineDiffType)}
            >
              <For each={Object.entries(LINE_DIFF_LABELS)}>
                {([value, label]) => <option value={value}>{label}</option>}
              </For>
            </Select>
          )}
        </Field>
        <Field label="Diff accent">
          {(id) => (
            <Select
              id={id}
              compact
              value={props.settings.accentColor}
              onChange={(e) => update("accentColor", e.currentTarget.value as AccentColor)}
            >
              <For each={Object.entries(ACCENT_LABELS)}>
                {([value, label]) => <option value={value}>{label}</option>}
              </For>
            </Select>
          )}
        </Field>
        <Field label="Code font">
          {(id) => (
            <Select
              id={id}
              compact
              value={props.settings.fontFamily}
              onChange={(e) => update("fontFamily", e.currentTarget.value as FontFamily)}
            >
              <For each={Object.entries(FONT_LABELS)}>
                {([value, label]) => <option value={value}>{label}</option>}
              </For>
              <Show when={installedFonts().length}>
                <optgroup label="Installed fonts">
                  <For each={installedFonts()}>
                    {(family) => <option value={`local:${family}`}>{family}</option>}
                  </For>
                </optgroup>
              </Show>
            </Select>
          )}
        </Field>
        <Show
          when={
            typeof window !== "undefined" &&
            typeof (window as LocalFontWindow).queryLocalFonts === "function"
          }
          fallback={
            <p class="text-xs text-text-muted">
              This browser cannot list installed fonts. Enter a font name below.
            </p>
          }
        >
          <Button size="sm" disabled={loadingFonts()} onClick={loadFonts}>
            {loadingFonts() ? "Loading fonts…" : "Load installed monospace fonts"}
          </Button>
        </Show>
        <Show when={fontMessage()}>
          <p role="status" class="text-xs text-text-muted">
            {fontMessage()}
          </p>
        </Show>
        <Field label="Other installed font">
          {(id) => (
            <form
              class="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const family = customFont().trim();
                if (family) update("fontFamily", `local:${family}`);
              }}
            >
              <TextInput
                id={id}
                placeholder="Exact font family name"
                value={customFont()}
                onInput={(event) => setCustomFont(event.currentTarget.value)}
              />
              <Button type="submit" size="sm" disabled={!customFont().trim()}>
                Use font
              </Button>
            </form>
          )}
        </Field>
        <Show when={props.children}>
          <div class="border-t border-border pt-3">{props.children}</div>
        </Show>
      </div>
    </Popover>
  );
}
