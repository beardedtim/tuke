import { Box, Button, defineStyle, Stack, Text } from "@chakra-ui/react";
import { type KeyboardEvent, useEffect, useId } from "react";
import { ChevronRightGlyph } from "../icons/Icons";
import browseTreeStyles from "./browse-tree-styles.json" with { type: "json" };

const navListCss = defineStyle(browseTreeStyles.navList);
const childListCss = defineStyle(browseTreeStyles.childList);
const leafButtonCss = defineStyle(browseTreeStyles.leafButton);
const branchButtonCss = defineStyle(browseTreeStyles.branchButton);
const branchLabelCss = defineStyle(browseTreeStyles.branchLabel);
const chevronCss = defineStyle(browseTreeStyles.chevron);

export interface BrowseTreeLeafNode {
  readonly kind: "leaf";
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly isActive: boolean;
}

export interface BrowseTreeBranchNode {
  readonly kind: "branch";
  readonly id: string;
  readonly label: string;
  readonly count?: number;
  readonly isExpanded: boolean;
  readonly isLoading?: boolean;
  readonly isLoadingMore?: boolean;
  readonly errorMessage?: string | null;
  readonly hasMore?: boolean;
  readonly children: readonly BrowseTreeNode[];
}

export type BrowseTreeNode = BrowseTreeBranchNode | BrowseTreeLeafNode;

export interface BrowseTreeProps {
  readonly ariaLabel: string;
  readonly nodes: readonly BrowseTreeNode[];
  readonly activeLeafId?: string | null | undefined;
  readonly isLoading?: boolean;
  readonly loadingLabel?: string;
  readonly emptyLabel?: string;
  readonly emptyBranchLabel?: string;
  readonly onToggleBranch: (branchId: string) => void;
  readonly onSelectLeaf: (leafId: string) => void;
  readonly onLoadMoreBranch?: (branchId: string) => void;
  readonly onRetryBranch?: (branchId: string) => void;
}

function getFocusableButtons(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.getElementsByTagName("button")).filter(
    (btn) => !btn.disabled,
  );
}

interface BrowseTreeSharedProps {
  readonly idPrefix: string;
  readonly loadingLabel: string;
  readonly emptyBranchLabel: string;
  readonly onToggleBranch: (branchId: string) => void;
  readonly onSelectLeaf: (leafId: string) => void;
  readonly onLoadMoreBranch?: ((branchId: string) => void) | undefined;
  readonly onRetryBranch?: ((branchId: string) => void) | undefined;
}

interface RenderBranchChildrenProps extends BrowseTreeSharedProps {
  readonly branch: BrowseTreeBranchNode;
  readonly childListId: string;
}

function BrowseTreeNodeItem({
  node,
  parentId,
  isRoot,
  idPrefix,
  loadingLabel,
  emptyBranchLabel,
  onToggleBranch,
  onSelectLeaf,
  onLoadMoreBranch,
  onRetryBranch,
}: BrowseTreeSharedProps & {
  readonly node: BrowseTreeNode;
  readonly parentId: string;
  readonly isRoot: boolean;
}) {
  if (node.kind === "leaf") {
    return (
      <Box as="li">
        <Button
          type="button"
          data-tree-scope={idPrefix}
          data-tree-node-id={node.id}
          data-tree-parent-id={parentId}
          size="sm"
          variant="ghost"
          css={leafButtonCss}
          aria-current={node.isActive ? "true" : undefined}
          onClick={() => onSelectLeaf(node.id)}
        >
          <Stack gap="0.5" minW="0" w="full">
            <Text as="span" fontSize="sm" lineHeight="1.35">
              {node.label}
            </Text>
            {node.detail ? (
              <Text as="span" fontSize="xs" color="fg.muted" lineClamp={1}>
                {node.detail}
              </Text>
            ) : null}
          </Stack>
        </Button>
      </Box>
    );
  }

  const childListId = `${idPrefix}-${encodeURIComponent(node.id)}`;

  return (
    <Box as="li">
      <Button
        type="button"
        data-tree-branch="true"
        data-tree-node-id={node.id}
        data-tree-parent-id={parentId}
        size="sm"
        variant="ghost"
        css={branchButtonCss}
        aria-expanded={node.isExpanded}
        aria-controls={node.isExpanded ? childListId : undefined}
        onClick={() => onToggleBranch(node.id)}
      >
        <Box
          as="span"
          data-expanded={node.isExpanded ? "true" : "false"}
          css={chevronCss}
        >
          <ChevronRightGlyph size={14} />
        </Box>
        <Text
          as="span"
          data-root-branch={isRoot ? "true" : "false"}
          css={branchLabelCss}
        >
          {node.label}
        </Text>
        {node.count !== undefined ? (
          <Text as="span" fontSize="xs" color="fg.muted" flexShrink={0}>
            {node.count}
          </Text>
        ) : null}
      </Button>

      {node.isExpanded ? (
        <BrowseTreeBranchChildren
          branch={node}
          childListId={childListId}
          idPrefix={idPrefix}
          loadingLabel={loadingLabel}
          emptyBranchLabel={emptyBranchLabel}
          onToggleBranch={onToggleBranch}
          onSelectLeaf={onSelectLeaf}
          onLoadMoreBranch={onLoadMoreBranch}
          onRetryBranch={onRetryBranch}
        />
      ) : null}
    </Box>
  );
}

function BrowseTreeBranchChildren({
  branch,
  childListId,
  idPrefix,
  loadingLabel,
  emptyBranchLabel,
  onToggleBranch,
  onSelectLeaf,
  onLoadMoreBranch,
  onRetryBranch,
}: RenderBranchChildrenProps) {
  if (branch.children.length === 0) {
    return (
      <Box as="ul" id={childListId} css={childListCss}>
        <Box as="li" px="2" py="1.5">
          {branch.isLoading ? (
            <Text role="status" fontSize="xs" color="fg.muted">
              {loadingLabel}
            </Text>
          ) : branch.errorMessage ? (
            <Stack gap="1.5">
              <Text role="alert" fontSize="xs" color="fg">
                {branch.errorMessage}
              </Text>
              {onRetryBranch ? (
                <Button
                  type="button"
                  data-tree-parent-id={branch.id}
                  size="xs"
                  minH="34px"
                  variant="outline"
                  alignSelf="flex-start"
                  onClick={() => onRetryBranch(branch.id)}
                >
                  Retry
                </Button>
              ) : null}
            </Stack>
          ) : (
            <Text fontSize="xs" color="fg.muted">
              {emptyBranchLabel}
            </Text>
          )}
        </Box>
      </Box>
    );
  }

  return (
    <Box as="ul" id={childListId} css={childListCss}>
      {branch.children.map((child) => (
        <BrowseTreeNodeItem
          key={child.id}
          node={child}
          parentId={branch.id}
          isRoot={false}
          idPrefix={idPrefix}
          loadingLabel={loadingLabel}
          emptyBranchLabel={emptyBranchLabel}
          onToggleBranch={onToggleBranch}
          onSelectLeaf={onSelectLeaf}
          onLoadMoreBranch={onLoadMoreBranch}
          onRetryBranch={onRetryBranch}
        />
      ))}
      {branch.errorMessage ? (
        <Box as="li" px="2" py="1.5">
          <Stack gap="1.5">
            <Text role="alert" fontSize="xs" color="fg">
              {branch.errorMessage}
            </Text>
            {onRetryBranch ? (
              <Button
                type="button"
                data-tree-parent-id={branch.id}
                size="xs"
                minH="34px"
                variant="outline"
                alignSelf="flex-start"
                onClick={() => onRetryBranch(branch.id)}
              >
                Retry
              </Button>
            ) : null}
          </Stack>
        </Box>
      ) : null}
      {branch.hasMore && onLoadMoreBranch ? (
        <Box as="li" pt="0.5">
          <Button
            type="button"
            data-tree-parent-id={branch.id}
            size="xs"
            variant="outline"
            w="full"
            minH="34px"
            disabled={Boolean(branch.isLoadingMore)}
            onClick={() => onLoadMoreBranch(branch.id)}
          >
            {branch.isLoadingMore ? "Loading more..." : "Load more"}
          </Button>
        </Box>
      ) : null}
    </Box>
  );
}

export function BrowseTree({
  ariaLabel,
  nodes,
  activeLeafId = null,
  isLoading = false,
  loadingLabel = "Loading...",
  emptyLabel = "Nothing to browse yet.",
  emptyBranchLabel = "No items available.",
  onToggleBranch,
  onSelectLeaf,
  onLoadMoreBranch,
  onRetryBranch,
}: BrowseTreeProps) {
  const idPrefix = useId();

  useEffect(() => {
    for (const btn of document.getElementsByTagName("button")) {
      if (
        btn.dataset.treeScope === idPrefix &&
        btn.dataset.treeNodeId === activeLeafId
      ) {
        btn.scrollIntoView({ block: "nearest" });
      }
    }
  }, [activeLeafId, idPrefix]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = getFocusableButtons(event.currentTarget);
    const currentIdx = buttons.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    const currentButton = buttons[currentIdx];
    if (!currentButton) {
      return;
    }
    const focusIndex = (idx: number) => {
      (buttons[idx] ?? currentButton).focus();
    };

    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusIndex(currentIdx + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      focusIndex(currentIdx - 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      focusIndex(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      focusIndex(buttons.length - 1);
      return;
    }

    const nodeId = String(currentButton.dataset.treeNodeId);
    const parentId = String(currentButton.dataset.treeParentId);
    const isBranch = currentButton.dataset.treeBranch === "true";
    const isExpanded = currentButton.getAttribute("aria-expanded") === "true";

    if (event.key === "ArrowRight" && isBranch) {
      event.preventDefault();
      if (!isExpanded) {
        onToggleBranch(nodeId);
      } else {
        focusIndex(
          buttons.findIndex((btn) => btn.dataset.treeParentId === nodeId),
        );
      }
      return;
    }

    if (event.key === "ArrowLeft") {
      if (isBranch && isExpanded) {
        event.preventDefault();
        onToggleBranch(nodeId);
      } else if (parentId.length > 0) {
        event.preventDefault();
        focusIndex(
          buttons.findIndex((btn) => btn.dataset.treeNodeId === parentId),
        );
      }
    }
  };

  return (
    <Box
      as="nav"
      aria-label={ariaLabel}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      {isLoading && nodes.length === 0 ? (
        <Text role="status" fontSize="xs" color="fg.muted" px="2" py="2">
          {loadingLabel}
        </Text>
      ) : nodes.length === 0 ? (
        <Text fontSize="xs" color="fg.muted" px="2" py="2">
          {emptyLabel}
        </Text>
      ) : (
        <Box as="ul" css={navListCss}>
          {nodes.map((node) => (
            <BrowseTreeNodeItem
              key={node.id}
              node={node}
              parentId=""
              isRoot
              idPrefix={idPrefix}
              loadingLabel={loadingLabel}
              emptyBranchLabel={emptyBranchLabel}
              onToggleBranch={onToggleBranch}
              onSelectLeaf={onSelectLeaf}
              onLoadMoreBranch={onLoadMoreBranch}
              onRetryBranch={onRetryBranch}
            />
          ))}
        </Box>
      )}
    </Box>
  );
}
