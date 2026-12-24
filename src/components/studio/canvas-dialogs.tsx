'use client';

// canvas-dialogs.tsx — 集中挂载证据墙关联的 6 个弹层/抽屉，减轻 canvas-tab.tsx 体积
import type { BoardEdge, BoardNode, SessionFull } from '@/lib/types';
import { AddClueDialog } from './add-clue-dialog';
import { BoardHealthDialog } from './board-health-dialog';
import { CompareNodesDialog } from './compare-nodes-dialog';
import { KnowledgeImportDialog } from './knowledge-import-dialog';
import { LocalImportDialog } from './local-import-dialog';
import { NodeInspector } from './node-inspector';

export function CanvasDialogs({
  session,
  nodes,
  edges,
  selectedNodesList,
  compareOpen,
  onCompareOpenChange,
  knowledgeOpen,
  onKnowledgeOpenChange,
  localImportOpen,
  onLocalImportOpenChange,
  droppedImportFile,
  onConsumeDroppedFile,
  healthOpen,
  onHealthOpenChange,
  onInspectNode,
  onFocusNode,
}: {
  session: SessionFull | null;
  nodes: BoardNode[];
  edges: BoardEdge[];
  selectedNodesList: BoardNode[];
  compareOpen: boolean;
  onCompareOpenChange: (open: boolean) => void;
  knowledgeOpen: boolean;
  onKnowledgeOpenChange: (open: boolean) => void;
  localImportOpen: boolean;
  onLocalImportOpenChange: (open: boolean) => void;
  droppedImportFile: File | null;
  onConsumeDroppedFile: () => void;
  healthOpen: boolean;
  onHealthOpenChange: (open: boolean) => void;
  onInspectNode: (id: string) => void;
  onFocusNode: (nodeId: string) => void;
}) {
  return (
    <>
      <AddClueDialog />
      <CompareNodesDialog
        open={compareOpen}
        onOpenChange={onCompareOpenChange}
        nodes={selectedNodesList}
        allNodes={nodes}
        edges={edges}
        sessionTitle={session?.title}
        onInspectNode={onInspectNode}
      />
      <KnowledgeImportDialog open={knowledgeOpen} onOpenChange={onKnowledgeOpenChange} />
      {session && (
        <LocalImportDialog
          open={localImportOpen}
          onOpenChange={onLocalImportOpenChange}
          sessionId={session.id}
          initialFile={droppedImportFile}
          onConsumeInitialFile={onConsumeDroppedFile}
        />
      )}
      <BoardHealthDialog
        open={healthOpen}
        onOpenChange={onHealthOpenChange}
        onFocusNode={onFocusNode}
      />
      <NodeInspector />
    </>
  );
}
