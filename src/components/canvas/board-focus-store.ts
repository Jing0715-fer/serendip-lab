// board-focus-store.ts — 证据墙高频交互状态外置订阅库（悬停聚焦 / 选中状态 / 大画布紧凑模式）
// 将 hover 与 selection 从 ReactFlow 的 nodes/edges props 中彻底解耦，避免悬停或拖拽时全图 N+E 重建与重渲染。
import { createContext, useContext, useSyncExternalStore } from 'react';

type Listener = () => void;

export class BoardFocusStore {
  private listeners = new Set<Listener>();
  private hoveredNodeId: string | null = null;
  private selectedNodeIds = new Set<string>();
  private neighborMap = new Map<string, Set<string>>();
  private selectMode = false;
  private largeBoard = false;
  private leaveTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit() {
    for (const l of this.listeners) l();
  }

  setHoveredNodeId(id: string | null) {
    if (this.leaveTimer) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = null;
    }
    if (id === null) {
      // 45ms 防抖：鼠标跨卡片间隙移动时不闪烁取消再高亮
      this.leaveTimer = setTimeout(() => {
        this.leaveTimer = null;
        if (this.hoveredNodeId !== null) {
          this.hoveredNodeId = null;
          this.emit();
        }
      }, 45);
      return;
    }
    if (this.hoveredNodeId === id) return;
    this.hoveredNodeId = id;
    this.emit();
  }

  setSelectedNodeIds(ids: string[]) {
    if (ids.length === this.selectedNodeIds.size && ids.every((id) => this.selectedNodeIds.has(id))) {
      return;
    }
    this.selectedNodeIds = new Set(ids);
    this.emit();
  }

  syncBoardMeta(neighborMap: Map<string, Set<string>>, selectMode: boolean, largeBoard: boolean) {
    const changed =
      this.neighborMap !== neighborMap ||
      this.selectMode !== selectMode ||
      this.largeBoard !== largeBoard;
    this.neighborMap = neighborMap;
    this.selectMode = selectMode;
    this.largeBoard = largeBoard;
    if (selectMode && this.hoveredNodeId !== null) {
      this.hoveredNodeId = null;
    }
    if (changed) this.emit();
  }

  dispose() {
    if (this.leaveTimer) {
      clearTimeout(this.leaveTimer);
      this.leaveTimer = null;
    }
    this.listeners.clear();
  }

  /** O(1) 查询某节点是否因悬停其他非邻接节点而应淡化 */
  isNodeHoverDimmed(nodeId: string): boolean {
    if (this.selectMode || this.hoveredNodeId === null) return false;
    if (this.hoveredNodeId === nodeId) return false;
    return !(this.neighborMap.get(this.hoveredNodeId)?.has(nodeId) ?? false);
  }

  /**
   * O(1) 计算单条边的交互状态位掩码（原始整数，useSyncExternalStore 无对象分配）：
   * bit 0 (1): hoverHit（悬停命中任一端）
   * bit 1 (2): hoverOther（悬停了其他无关节点）
   * bit 2 (4): selHit（选中命中任一端）
   * bit 3 (8): selOther（选中了其他无关节点）
   * bit 4 (16): compact（大画布精简绘制模式）
   */
  getEdgeFocusMask(source: string, target: string): number {
    let mask = 0;
    if (!this.selectMode && this.hoveredNodeId !== null) {
      if (this.hoveredNodeId === source || this.hoveredNodeId === target) mask |= 1;
      else mask |= 2;
    }
    if (this.selectedNodeIds.size > 0) {
      if (this.selectedNodeIds.has(source) || this.selectedNodeIds.has(target)) mask |= 4;
      else mask |= 8;
    }
    if (this.largeBoard) mask |= 16;
    return mask;
  }
}

export const BoardFocusContext = createContext<BoardFocusStore | null>(null);

export function useNodeHoverDimmed(nodeId: string): boolean {
  const store = useContext(BoardFocusContext);
  return useSyncExternalStore(
    (cb) => (store ? store.subscribe(cb) : () => {}),
    () => (store ? store.isNodeHoverDimmed(nodeId) : false),
    () => false
  );
}

export function useEdgeFocusMask(source: string, target: string): number {
  const store = useContext(BoardFocusContext);
  return useSyncExternalStore(
    (cb) => (store ? store.subscribe(cb) : () => {}),
    () => (store ? store.getEdgeFocusMask(source, target) : 0),
    () => 0
  );
}
