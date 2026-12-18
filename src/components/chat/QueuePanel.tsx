import { computed, Text, View } from "nsh";

export interface QueuePanelProps {
  steeringQueue: readonly string[];
  followUpQueue: readonly string[];
}

/**
 * Displays pending steer and follow-up messages queued while the agent is running.
 */
export function QueuePanel(props: QueuePanelProps) {
  const hasQueued = computed(
    () => props.steeringQueue.length > 0 || props.followUpQueue.length > 0,
  );

  return (
    <If when={hasQueued()}>
      <View
        testID="queue-panel"
        class="rounded-lg border border-border bg-muted/40 px-3 py-2 gap-1.5"
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-muted-foreground font-medium" style={{ fontSize: 11 }}>
            Queued messages
          </Text>
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            Esc to clear &amp; edit
          </Text>
        </View>

        <If when={props.steeringQueue.length > 0}>
          <View testID="queue-steer-group" class="flex-row flex-wrap items-center gap-1.5">
            <View class="px-1.5 py-0.5 rounded bg-primary/15 border border-primary/40">
              <Text class="text-primary font-medium" style={{ fontSize: 10 }}>
                Steer
              </Text>
            </View>
            <Each of={props.steeringQueue} key="index">
              {(item, index) => (
                <View
                  testID={`queue-steer-item-${index()}`}
                  class="px-2 py-0.5 rounded-md bg-card border border-border max-w-[320px]"
                >
                  <Text
                    class="text-foreground"
                    style={{ fontSize: 11, numberOfLines: 1 }}
                  >
                    {() => item()}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={props.followUpQueue.length > 0}>
          <View testID="queue-followup-group" class="flex-row flex-wrap items-center gap-1.5">
            <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
              <Text class="text-secondary-foreground font-medium" style={{ fontSize: 10 }}>
                Follow-up
              </Text>
            </View>
            <Each of={props.followUpQueue} key="index">
              {(item, index) => (
                <View
                  testID={`queue-followup-item-${index()}`}
                  class="px-2 py-0.5 rounded-md bg-card border border-border max-w-[320px]"
                >
                  <Text
                    class="text-foreground"
                    style={{ fontSize: 11, numberOfLines: 1 }}
                  >
                    {() => item()}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </If>
  );
}
