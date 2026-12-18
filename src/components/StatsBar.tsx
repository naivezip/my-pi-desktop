import { computed, Text, View, type JSX } from "nsh";
import type { ContextUsage, SessionStats } from "../rpc/types";

export interface StatsBarProps {
  stats: SessionStats | null;
  isRunning?: boolean;
  isCompacting?: boolean;
  extensionStatusSlot?: JSX.Element;
}

/** Formats token counts compactly without ever producing NaN. */
export function formatCompactTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "--";
  }
  const safe = Math.max(0, Math.round(value));
  if (safe >= 1_000_000) {
    return `${(safe / 1_000_000).toFixed(2)}M`;
  }
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`;
  }
  return String(safe);
}

/** Formats cumulative USD cost safely. */
export function formatCostUsd(cost: number | null | undefined): string {
  if (cost === null || cost === undefined || !Number.isFinite(cost)) {
    return "$--";
  }
  const safe = Math.max(0, cost);
  if (safe === 0) {
    return "$0.00";
  }
  if (safe < 0.01) {
    return `$${safe.toFixed(4)}`;
  }
  return `$${safe.toFixed(2)}`;
}

/** Formats context window usage with `--` fallback when missing or null after compaction. */
export function formatContextSummary(contextUsage?: ContextUsage | null): string {
  if (!contextUsage) {
    return "Context: --";
  }
  const windowLabel =
    Number.isFinite(contextUsage.contextWindow) && contextUsage.contextWindow > 0
      ? formatCompactTokens(contextUsage.contextWindow)
      : "--";
  if (
    contextUsage.tokens === null ||
    contextUsage.percent === null ||
    !Number.isFinite(contextUsage.tokens) ||
    !Number.isFinite(contextUsage.percent)
  ) {
    return `Context: -- / ${windowLabel}`;
  }
  const pct = Math.max(0, Math.min(100, contextUsage.percent));
  return `Context: ${formatCompactTokens(contextUsage.tokens)} / ${windowLabel} (${pct.toFixed(1)}%)`;
}

/**
 * Bottom status bar displaying token usage, cumulative cost, and context window percentage.
 */
export function StatsBar(props: StatsBarProps) {
  const tokensText = computed(() => {
    const current = props.stats;
    if (!current) {
      return "Tokens: --";
    }
    const cacheTotal = current.tokens.cacheRead + current.tokens.cacheWrite;
    return `Tokens: ${formatCompactTokens(current.tokens.total)} (in ${formatCompactTokens(current.tokens.input)} / out ${formatCompactTokens(current.tokens.output)} / cache ${formatCompactTokens(cacheTotal)})`;
  });

  const costText = computed(() => {
    const current = props.stats;
    return current ? `Cost: ${formatCostUsd(current.cost)}` : "Cost: $--";
  });

  const contextText = computed(() =>
    formatContextSummary(props.stats?.contextUsage),
  );

  const activityText = computed(() => {
    if (props.isCompacting) {
      return "Compacting...";
    }
    if (props.isRunning) {
      return "Running...";
    }
    return "Idle";
  });

  return (
    <View
      testID="stats-bar"
      class="flex-row flex-wrap items-center justify-between border-t border-border bg-card/80 px-4 py-1.5 gap-3"
    >
      <View class="flex-row flex-wrap items-center gap-4 flex-1">
        <Text testID="stats-tokens" class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
          {() => tokensText()}
        </Text>
        <Text testID="stats-cost" class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
          {() => costText()}
        </Text>
        <Text testID="stats-context" class="text-muted-foreground font-mono" style={{ fontSize: 11 }}>
          {() => contextText()}
        </Text>
      </View>
      <View class="flex-row items-center gap-3">
        <If when={props.extensionStatusSlot}>{(slot) => slot()}</If>
        <Text testID="stats-activity" class="text-muted-foreground font-medium" style={{ fontSize: 11 }}>
          {() => activityText()}
        </Text>
      </View>
    </View>
  );
}
