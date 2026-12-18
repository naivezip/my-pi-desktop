import { host, mount, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import { SessionHeader } from "./SessionHeader";
import type { CompactionUiState, ModelInfo, ThinkingLevel } from "./types";

const TEST_MODELS: readonly ModelInfo[] = [
  {
    id: "claude-sonnet-4-20250514",
    name: "Claude Sonnet 4",
    provider: "anthropic",
    reasoning: true,
    contextWindow: 200000,
  },
  {
    id: "gpt-4o",
    name: "GPT-4o",
    provider: "openai",
    reasoning: false,
    contextWindow: 128000,
  },
  {
    id: "o3-mini",
    name: "o3-mini",
    provider: "openai",
    reasoning: true,
    contextWindow: 200000,
  },
];

function TopbarHarness() {
  const params = host.params as Record<string, unknown>;
  const failModelSwitch = signal(params.failModelSwitch === true);
  const failThinkingSwitch = signal(params.failThinkingSwitch === true);

  const activeModel = signal<ModelInfo | null>(
    params.initialNonReasoning === true ? TEST_MODELS[1] : TEST_MODELS[0]
  );
  const thinkingLevel = signal<ThinkingLevel>(
    params.initialNonReasoning === true ? "off" : "medium"
  );
  const availableLevels = signal<readonly ThinkingLevel[]>(
    params.initialNonReasoning === true
      ? ["off"]
      : ["off", "minimal", "low", "medium", "high"]
  );
  const modelSwitchError = signal<string | null>(null);
  const thinkingSwitchError = signal<string | null>(null);
  const compactionState = signal<CompactionUiState>({ kind: "idle" });
  const stderrOpen = signal(false);
  const treeOpen = signal(false);
  const sessionName = signal<string | null>("M1 Review");
  const lastEvent = signal("ready");

  async function handleSelectModel(provider: string, modelId: string) {
    lastEvent.set(`select-model:${provider}/${modelId}`);
    if (failModelSwitch()) {
      modelSwitchError.set("RPC error: model unavailable");
      throw new Error("RPC error: model unavailable");
    }
    const found = TEST_MODELS.find((m) => m.provider === provider && m.id === modelId);
    if (!found) {
      modelSwitchError.set("Unknown model");
      return;
    }
    modelSwitchError.set(null);
    activeModel.set(found);
    if (found.reasoning) {
      availableLevels.set(["off", "minimal", "low", "medium", "high"]);
      if (thinkingLevel() === "off") {
        thinkingLevel.set("medium");
      }
    } else {
      availableLevels.set(["off"]);
      thinkingLevel.set("off");
    }
  }

  async function handleSelectThinking(level: ThinkingLevel) {
    lastEvent.set(`select-thinking:${level}`);
    if (failThinkingSwitch()) {
      thinkingSwitchError.set("Failed to update thinking level");
      throw new Error("Failed to update thinking level");
    }
    thinkingSwitchError.set(null);
    thinkingLevel.set(level);
  }

  async function handleCompact(customInstructions?: string) {
    lastEvent.set(`compact:${customInstructions ?? ""}`);
    compactionState.set({ kind: "compacting", reason: "manual" });
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    compactionState.set({
      kind: "completed",
      result: {
        tokensBefore: 12000,
        estimatedTokensAfter: 3200,
        summary: customInstructions ? `Kept: ${customInstructions}` : "Compacted older turns.",
      },
    });
  }

  return (
    <View class="flex-1 bg-background">
      <SessionHeader
        cwd={"C:\\repo\\pi"}
        sessionId="sess-123"
        sessionName={sessionName()}
        connectionStatus="online"
        activeModel={activeModel()}
        availableModels={TEST_MODELS}
        modelSwitchError={modelSwitchError()}
        thinkingLevel={thinkingLevel()}
        availableThinkingLevels={availableLevels()}
        thinkingSwitchError={thinkingSwitchError()}
        compactionState={compactionState()}
        stderrCount={2}
        stderrUnreadCount={2}
        stderrOpen={stderrOpen()}
        onSelectModel={handleSelectModel}
        onSelectThinkingLevel={handleSelectThinking}
        onCompact={handleCompact}
        onResetCompactionState={() => compactionState.set({ kind: "idle" })}
        onToggleStderr={() => {
          stderrOpen.update((v) => !v);
          lastEvent.set("toggle-stderr");
        }}
        onRenameSession={(nextName) => {
          sessionName.set(nextName);
          lastEvent.set(`rename:${nextName}`);
        }}
        treeOpen={treeOpen()}
        onOpenTree={() => {
          treeOpen.update((v) => !v);
          lastEvent.set("open-tree");
        }}
        onCloneSession={() => {
          lastEvent.set("clone-session");
        }}
        onExportHtml={() => {
          lastEvent.set("export-html");
        }}
        onOpenSettings={() => {
          lastEvent.set("open-settings");
        }}
      />

      <View class="p-4 gap-2">
        <Text testID="harness-last-event" class="text-foreground" style={{ fontSize: 12 }}>
          {lastEvent()}
        </Text>
        <View class="flex-row gap-2">
          <Button
            testID="harness-set-non-reasoning"
            class="px-2 py-1 rounded bg-secondary border border-border"
            onPress={() => {
              activeModel.set(TEST_MODELS[1]);
              availableLevels.set(["off"]);
              thinkingLevel.set("off");
            }}
          >
            <Text style={{ fontSize: 11 }}>Switch Non-Reasoning</Text>
          </Button>
          <Button
            testID="harness-toggle-model-fail"
            class="px-2 py-1 rounded bg-secondary border border-border"
            onPress={() => failModelSwitch.update((v) => !v)}
          >
            <Text style={{ fontSize: 11 }}>Toggle Model Fail</Text>
          </Button>
          <Button
            testID="harness-set-thinking-high"
            class="px-2 py-1 rounded bg-secondary border border-border"
            onPress={() => {
              void handleSelectThinking("high").catch(() => undefined);
            }}
          >
            <Text style={{ fontSize: 11 }}>Trigger Thinking High</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Topbar Harness" defaultSize={{ width: 1024, height: 720 }}>
    {TopbarHarness}
  </Window>
));
