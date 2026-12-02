import type { Component } from "solid-js";

interface IconProps {
  size?: number;
  class?: string;
}

/** Stroke-based chevron down icon */
export const ChevronDownIcon: Component<IconProps> = (props) => (
  <svg
    width={props.size ?? 16}
    height={props.size ?? 16}
    viewBox="0 0 16 16"
    fill="currentColor"
    class={props.class}
  >
    <path
      d="M4.5 5.5L8 9l3.5-3.5"
      stroke="currentColor"
      stroke-width="1.5"
      fill="none"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);
