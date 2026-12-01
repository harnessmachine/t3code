import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { T, useGT } from "gt-react";
import { BotIcon, RotateCwIcon } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";

import { ThreadRelationshipIcon } from "../../components/chat/ThreadRelationshipIcon";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import {
  resolveSubagentStatus,
  type SidebarSubagentThreadLike,
  type SubagentBranchNode,
} from "./subagentBranches";

export interface SidebarSubagentBranchProps {
  readonly parentRowId: string;
  readonly nodes: ReadonlyArray<SubagentBranchNode>;
  readonly activeThreadKey?: string | null | undefined;
  readonly activeSideThreadKey?: string | null | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenSide: (thread: SidebarSubagentThreadLike) => void;
  readonly onOpenMain: (thread: SidebarSubagentThreadLike) => void;
}

interface SidebarSubagentRowProps {
  readonly node: SubagentBranchNode;
  readonly parentRowId: string;
  readonly activeThreadKey?: string | null | undefined;
  readonly activeSideThreadKey?: string | null | undefined;
  readonly onOpenSide: (thread: SidebarSubagentThreadLike) => void;
  readonly onOpenMain: (thread: SidebarSubagentThreadLike) => void;
}

function SidebarSubagentRow(props: SidebarSubagentRowProps) {
  const { node, parentRowId, activeThreadKey, activeSideThreadKey, onOpenSide, onOpenMain } = props;
  const rowId = `subagent:${node.threadKey}`;
  const displayTitle = formatSubagentDisplayTitle(node.thread.title);
  const status = resolveSubagentStatus(node.thread);
  const isSelected = activeThreadKey === node.threadKey || activeSideThreadKey === node.threadKey;

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey) {
      onOpenMain(node.thread);
      return;
    }
    onOpenSide(node.thread);
  };

  const handleAuxClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    onOpenMain(node.thread);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey) {
      onOpenMain(node.thread);
      return;
    }
    onOpenSide(node.thread);
  };

  return (
    <li className="list-none" data-subagent-depth={node.depth}>
      <SharedTooltipTrigger
        side="right"
        label={displayTitle}
        render={
          <button
            type="button"
            data-sidebar-row={rowId}
            data-sidebar-parent={parentRowId}
            data-subagent-thread-key={node.threadKey}
            aria-current={isSelected ? "page" : undefined}
            onClick={handleClick}
            onAuxClick={handleAuxClick}
            onKeyDown={handleKeyDown}
            className={cn(
              "group/subagent-row flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isSelected
                ? "bg-sidebar-row-active text-sidebar-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70"
                : "text-sidebar-muted-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          />
        }
      >
        <ThreadRelationshipIcon status={status} fallbackIcon={BotIcon} />
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            isSelected || node.isLive ? "font-medium text-foreground" : "font-normal",
          )}
          dir={textDirection(displayTitle)}
        >
          {displayTitle}
        </span>
      </SharedTooltipTrigger>
      {node.children.length > 0 ? (
        <ul className="mt-0.5 ml-3 flex list-none flex-col gap-0.5 border-l border-border/50 pl-3">
          {node.children.map((child) => (
            <SidebarSubagentRow
              key={child.threadKey}
              node={child}
              parentRowId={rowId}
              activeThreadKey={activeThreadKey}
              activeSideThreadKey={activeSideThreadKey}
              onOpenSide={onOpenSide}
              onOpenMain={onOpenMain}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function SidebarSubagentBranch(props: SidebarSubagentBranchProps) {
  const gt = useGT();
  const {
    parentRowId,
    nodes,
    activeThreadKey,
    activeSideThreadKey,
    loading = false,
    error = null,
    onRetry,
    onOpenSide,
    onOpenMain,
  } = props;

  if (nodes.length === 0 && !loading && error === null) {
    return null;
  }

  return (
    <ul
      data-sidebar-subagent-branch={parentRowId}
      aria-label={gt("Subagent threads")}
      className="mt-0.5 mb-1 ml-3 flex list-none flex-col gap-0.5 border-l border-border/50 pl-3"
    >
      {nodes.map((node) => (
        <SidebarSubagentRow
          key={node.threadKey}
          node={node}
          parentRowId={parentRowId}
          activeThreadKey={activeThreadKey}
          activeSideThreadKey={activeSideThreadKey}
          onOpenSide={onOpenSide}
          onOpenMain={onOpenMain}
        />
      ))}
      {loading && nodes.length === 0 ? (
        <li
          role="status"
          data-subagent-branch-loading="true"
          className="flex h-7 items-center gap-2 px-2 text-xs text-muted-foreground"
        >
          <Spinner className="size-3 shrink-0" />
          <span className="truncate">
            <T>Loading subagents…</T>
          </span>
        </li>
      ) : null}
      {error !== null ? (
        <li
          role="alert"
          data-subagent-branch-error="true"
          className="flex h-7 items-center justify-between gap-2 px-2 text-xs text-muted-foreground"
        >
          <SharedTooltipTrigger
            side="right"
            label={error}
            render={<span className="min-w-0 truncate" />}
          >
            <T>Could not load subagents</T>
          </SharedTooltipTrigger>
          {onRetry !== undefined ? (
            <button
              type="button"
              data-subagent-branch-retry="true"
              onClick={(event) => {
                event.stopPropagation();
                onRetry();
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-2xs font-medium text-foreground/80 hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <RotateCwIcon aria-hidden className="size-3" />
              <T>Retry</T>
            </button>
          ) : null}
        </li>
      ) : null}
    </ul>
  );
}
