import { For, Show } from "solid-js";
import { ConversationMessage, ToolActivityItem } from "../events/uiEvents";
import { ThemeTokens } from "../theme/tokens";
import { EmptyState } from "./EmptyState";
import { Message } from "./Message";
import { ToolActivity } from "./ToolActivity";

export interface ConversationViewProps {
  messages: ConversationMessage[];
  toolActivities: ToolActivityItem[];
  workspace: string;
  model: string;
  role: string;
  toolCount: number;
  showToolDetails: boolean;
  theme: ThemeTokens;
}

export function ConversationView(props: ConversationViewProps) {
  const isEmpty = () => props.messages.length === 0 && props.toolActivities.length === 0;

  return (
    <Show
      when={!isEmpty()}
      fallback={
        <EmptyState
          workspace={props.workspace}
          model={props.model}
          role={props.role}
          toolCount={props.toolCount}
          theme={props.theme}
        />
      }
    >
      <scrollbox flexGrow={1} width="100%" stickyScroll stickyStart="bottom" paddingTop={1}>
        <For each={props.messages}>
          {(msg) => <Message message={msg} roleLabel={props.role} theme={props.theme} />}
        </For>
        <Show when={props.toolActivities.length > 0}>
          <box flexDirection="column" marginBottom={1}>
            <For each={props.toolActivities}>
              {(item) => (
                <ToolActivity item={item} showDetails={props.showToolDetails} theme={props.theme} />
              )}
            </For>
          </box>
        </Show>
      </scrollbox>
    </Show>
  );
}
