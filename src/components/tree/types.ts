import type { SessionEntry, SessionTreeNode } from "../../rpc/types";

export type { SessionEntry, SessionTreeNode };

export interface SessionTreeDrawerProps {
  open: boolean;
  onClose: () => void;
  tree: readonly SessionTreeNode[];
  leafId: string | null;
  forkableEntryIds?: ReadonlySet<string> | readonly string[];
  loading?: boolean;
  error?: string | null;
  forkingEntryId?: string | null;
  onRefresh?: () => void | Promise<void>;
  onFork: (entryId: string) => void | Promise<void>;
}

export interface FlattenedTreeRow {
  id: string;
  depth: number;
  connector: string;
  isBranchChild: boolean;
  typeLabel: string;
  summary: string;
  label?: string;
  timestamp: string;
  entry: SessionEntry;
}
