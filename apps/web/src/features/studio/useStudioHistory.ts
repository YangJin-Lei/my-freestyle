import { useCallback, useState } from "react";
import type { FitStyle, PosePresetId } from "../../api";
import type { StudioFraming, StudioStageView, StudioTabId } from "./types";

export interface StudioHistorySnapshot {
  readonly tab: StudioTabId;
  readonly stageView: StudioStageView;
  readonly framing: StudioFraming;
  readonly showGuides: boolean;
  readonly compareOriginal: boolean;
  readonly selectedSize: string;
  readonly garmentLengthCm: number;
  readonly garmentShoulderCm: number;
  readonly garmentChestCm: number;
  readonly sleeveLengthCm?: number;
  readonly fitStyle: "" | FitStyle;
  readonly fabric: string;
  readonly selectedOutfitItemIds: readonly string[];
  readonly activePosePreset: PosePresetId;
}

export interface StudioHistoryState {
  readonly entries: readonly StudioHistorySnapshot[];
  readonly index: number;
}

const MAX_HISTORY_ENTRIES = 40;

function snapshotsEqual(left: StudioHistorySnapshot, right: StudioHistorySnapshot): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function createHistoryState(initial: StudioHistorySnapshot): StudioHistoryState {
  return {
    entries: [initial],
    index: 0,
  };
}

export function pushHistorySnapshot(
  state: StudioHistoryState,
  snapshot: StudioHistorySnapshot,
): StudioHistoryState {
  const current = state.entries[state.index];
  if (current && snapshotsEqual(current, snapshot)) {
    return state;
  }
  const head = state.entries.slice(0, state.index + 1);
  const appended = [...head, snapshot];
  const entries =
    appended.length > MAX_HISTORY_ENTRIES
      ? appended.slice(appended.length - MAX_HISTORY_ENTRIES)
      : appended;
  return {
    entries,
    index: entries.length - 1,
  };
}

export function undoHistoryState(state: StudioHistoryState): StudioHistoryState {
  if (state.index <= 0) {
    return state;
  }
  return {
    ...state,
    index: state.index - 1,
  };
}

export function redoHistoryState(state: StudioHistoryState): StudioHistoryState {
  if (state.index >= state.entries.length - 1) {
    return state;
  }
  return {
    ...state,
    index: state.index + 1,
  };
}

export function currentHistorySnapshot(state: StudioHistoryState): StudioHistorySnapshot {
  return state.entries[state.index] as StudioHistorySnapshot;
}

export function useStudioHistory(initialSnapshot: StudioHistorySnapshot) {
  const [state, setState] = useState<StudioHistoryState>(() => createHistoryState(initialSnapshot));

  const push = useCallback((snapshot: StudioHistorySnapshot) => {
    setState((previous) => pushHistorySnapshot(previous, snapshot));
  }, []);

  const undo = useCallback((): StudioHistorySnapshot | undefined => {
    let resolved: StudioHistorySnapshot | undefined;
    setState((previous) => {
      if (previous.index <= 0) {
        return previous;
      }
      const next = undoHistoryState(previous);
      resolved = currentHistorySnapshot(next);
      return next;
    });
    return resolved;
  }, []);

  const redo = useCallback((): StudioHistorySnapshot | undefined => {
    let resolved: StudioHistorySnapshot | undefined;
    setState((previous) => {
      if (previous.index >= previous.entries.length - 1) {
        return previous;
      }
      const next = redoHistoryState(previous);
      resolved = currentHistorySnapshot(next);
      return next;
    });
    return resolved;
  }, []);

  const reset = useCallback((snapshot: StudioHistorySnapshot) => {
    setState(createHistoryState(snapshot));
  }, []);

  return {
    state,
    current: currentHistorySnapshot(state),
    canUndo: state.index > 0,
    canRedo: state.index < state.entries.length - 1,
    push,
    undo,
    redo,
    reset,
  };
}
