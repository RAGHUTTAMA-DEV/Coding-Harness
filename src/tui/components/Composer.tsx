import type { KeyBinding, TextareaRenderable } from "@opentui/core";
import { createEffect } from "solid-js";
import { ThemeTokens } from "../theme/tokens";

export interface ComposerProps {
  draft: string;
  focused: boolean;
  isBusy: boolean;
  role: string;
  model: string;
  mode: "prompt" | "shell";
  theme: ThemeTokens;
  onDraftChange: (value: string) => void;
  onSubmit: (value: string) => void;
}

const COMPOSER_KEY_BINDINGS: KeyBinding[] = [
  { name: "return", action: "submit" },
  { name: "return", shift: true, action: "newline" },
  { name: "j", ctrl: true, action: "newline" }
];

export function Composer(props: ComposerProps) {
  let textareaRef: TextareaRenderable | undefined;

  createEffect(() => {
    if (textareaRef && textareaRef.plainText !== props.draft) {
      textareaRef.setText(props.draft);
    }
  });

  const handleContentChange = () => {
    if (textareaRef) {
      props.onDraftChange(textareaRef.plainText);
    }
  };

  const handleSubmit = () => {
    const value = textareaRef ? textareaRef.plainText : props.draft;
    props.onSubmit(value);
  };

  return (
    <box flexDirection="column" width="100%" paddingLeft={1} paddingRight={1}>
      <box
        height={4}
        width="100%"
        border
        borderColor={
          props.mode === "shell"
            ? props.theme.warning
            : props.focused
            ? props.theme.accent
            : props.theme.border
        }
        backgroundColor={props.theme.surface}
        paddingLeft={1}
        paddingRight={1}
      >
        <textarea
          ref={(el: TextareaRenderable) => {
            textareaRef = el;
          }}
          initialValue={props.draft}
          focused={props.focused}
          placeholder={
            props.isBusy
              ? "Agent is running... Press Esc or Ctrl+C to interrupt"
              : props.mode === "shell"
              ? "Shell mode: enter guarded command (Esc to exit shell mode)..."
              : "Ask Coding-Harness..."
          }
          textColor={props.theme.text}
          focusedTextColor={props.theme.text}
          backgroundColor={props.theme.surface}
          focusedBackgroundColor={props.theme.surface}
          keyBindings={COMPOSER_KEY_BINDINGS}
          onContentChange={handleContentChange}
          onSubmit={handleSubmit}
        />
      </box>
      <box
        height={1}
        width="100%"
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={1}
        paddingRight={1}
      >
        <text fg={props.mode === "shell" ? props.theme.warning : props.theme.textMuted}>
          {props.mode === "shell"
            ? "! SHELL MODE (guarded) · Esc to exit"
            : "@ files   / commands   ! shell"}
        </text>
        <text fg={props.theme.textMuted}>
          {props.role} · {props.model}
        </text>
      </box>
    </box>
  );
}
