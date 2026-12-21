// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { useNavigate } from '@tanstack/react-router'
import {
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  Link2,
  MousePointerClick,
  X,
} from 'lucide-react'
import { bomRowLabel, isBomRowPart, isPlmPart } from './cad-node-part'
import { summarizeSelectionGroup, uniformOwnerOf } from './cad-selection-group'
import type { CADPartTreeVisibility } from './CADPartTree'
import type { CADSelectionState } from './useCADSelectionState'
import type { CadModelNode } from '@cascadia/commons/vault/cad-nodes'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
} from '@/components/ui/ContextMenu'
import { StateBadge } from '@/components/items/StateBadge'
import { getItemDetailPath } from '@/items/item-type-ui'

/**
 * What the selected part of an assembly is, and what can be done with it.
 *
 * Two overlays over one selection: a caption naming the part, and the
 * right-click menu acting on it. They are together because they answer the
 * same question — "what is this thing I just clicked" — and apart from the
 * viewer because neither is about geometry. The canvas knows a glTF node key;
 * everything below is a PLM part with a number, a state and a detail page.
 */

/**
 * The caption, bottom center of the viewport.
 *
 * Bottom center rather than beside the file name at bottom left, which is
 * already occupied — and the only other thing that renders here is the
 * comparison's loading pill, which cannot coincide with a selection because
 * comparing turns picking off.
 */
export function CADSelectionCaption({
  selection,
}: {
  selection: CADSelectionState
}) {
  // A grouping row in the part tree selects several parts at once. There is
  // no single part to name, so the caption summarizes the group instead.
  if (selection.selectedGroup) {
    return <CADSelectionGroupCaption selection={selection} />
  }
  const node = selection.selectedNode
  if (!node) return null
  // An unmatched node is not a finding about the part the user clicked — it is
  // the normal state for models whose CAD names never appear in a BOM (every
  // IGES import, for example). Showing an amber "no matching part" bar on every
  // click is noise; the part tree already marks those rows. Deliberate
  // exclusions still say so, because someone recorded that decision.
  if (!node.part && node.resolution === 'unmatched') return null

  return (
    <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 max-w-[min(32rem,calc(100%-2rem))] bg-surface/90 backdrop-blur-sm px-3 py-2 rounded-lg shadow-lg">
      {isBomRowPart(node.part) ? (
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-fg truncate">
            {bomRowLabel(node.part)}
          </span>
          {node.part.quantity !== undefined && node.part.quantity !== '' && (
            <span className="text-[11px] tabular-nums text-fg-muted shrink-0">
              x{node.part.quantity}
            </span>
          )}
          <span
            className="inline-flex shrink-0 items-center rounded bg-accent-soft px-1 text-[10px] font-medium text-accent-fg"
            title={`Drawing BOM row ${node.part.number} — no PDM item`}
          >
            BOM
          </span>
        </div>
      ) : node.part ? (
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-fg shrink-0">
            {node.part.itemNumber}
          </span>
          <span className="text-xs text-fg-secondary truncate">
            {node.part.name ?? node.name}
          </span>
          <span className="text-[11px] text-fg-subtle shrink-0">
            Rev {node.part.revision}
          </span>
          <StateBadge itemType={node.part.itemType} state={node.part.state} />
        </div>
      ) : (
        <div className="flex items-center gap-2 min-w-0">
          <HelpCircle className="h-3.5 w-3.5 text-warning-fg shrink-0" />
          <span className="text-xs font-medium text-fg-secondary truncate">
            {node.name}
          </span>
          <span className="text-[11px] text-fg-muted shrink-0">
            {node.resolution === 'excluded'
              ? 'not a BOM part'
              : 'no matching part'}
          </span>
        </div>
      )}
    </div>
  )
}

/**
 * What a group selection is, from the parts it contains.
 *
 * A merged uniform chain (A) is every occurrence of one part, so the caption
 * can say "6 × ISO 657-SQ PIPE — BOM parts". A mixed group (an XREF group, the
 * Local solids bucket) has no single part to name, so it is named by the row
 * the reader clicked and counted instead.
 */
function CADSelectionGroupCaption({
  selection,
}: {
  selection: CADSelectionState
}) {
  const group = selection.selectedGroup
  if (!group) return null
  const keys = new Set(selection.selectedNodeKeys)
  const nodes = selection.nodes.filter((node) => keys.has(node.nodeKey))
  const { total, resolved, uniformPart } = summarizeSelectionGroup(nodes)
  const uniformPlmPart =
    uniformPart !== null && isPlmPart(uniformPart) ? uniformPart : null
  const ownerPart = group.candidate ?? uniformOwnerOf(nodes)

  let title = group.label
  let detail = `${total} ${total === 1 ? 'part' : 'parts'} selected`
  let badge: string | null = null
  if (uniformPlmPart !== null) {
    // Every leaf is the same PLM part: the count really is instances of it.
    title = `${total} \u00D7 ${uniformPlmPart.itemNumber}`
    detail = uniformPlmPart.name ?? 'linked parts'
    badge = 'linked'
  } else if (uniformPart !== null && isBomRowPart(uniformPart)) {
    title = `${total} \u00D7 ${bomRowLabel(uniformPart)}`
    detail = 'drawing BOM parts'
    badge = 'BOM'
  } else if (ownerPart !== null) {
    // The selected leaves are local geometry inside an owning part, not
    // occurrences of it: name the owner once and count the geometry.
    title = ownerPart.itemNumber
    detail = `${total} ${total === 1 ? 'solid' : 'solids'} selected`
  } else if (total > 0) {
    detail = `${total} ${total === 1 ? 'part' : 'parts'} \u00B7 ${resolved} resolved`
  }

  return (
    <div
      className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 max-w-[min(32rem,calc(100%-2rem))] bg-surface/90 backdrop-blur-sm px-3 py-2 rounded-lg shadow-lg"
      data-testid="cad-selection-group-caption"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-xs font-semibold text-fg truncate">{title}</span>
        {badge !== null && (
          <span
            className="inline-flex shrink-0 items-center rounded bg-accent-soft px-1 text-[10px] font-medium text-accent-fg"
            title={
              badge === 'BOM'
                ? 'Parts from the drawing BOM snapshot - no PDM item'
                : 'Linked PDM parts'
            }
          >
            {badge}
          </span>
        )}
        <span className="text-[11px] text-fg-muted truncate">{detail}</span>
        <button
          type="button"
          onClick={() => selection.select(null)}
          aria-label="Clear selection"
          title="Clear selection"
          className="ml-1 shrink-0 rounded p-1 text-fg-subtle hover:bg-surface-muted hover:text-fg"
          data-testid="cad-selection-group-clear"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}

/**
 * The right-click menu for the selected part.
 *
 * Acts on the *selection* rather than on a separate right-click target,
 * because right-clicking a part selects it — which is both what CAD tools do
 * and what removes the one race worth avoiding here: the menu renders in a
 * commit after the click that set the selection, so there is no window in
 * which it can point at the part selected before it.
 */
export function CADSelectionMenu({
  selection,
  onRelink,
  visibility,
}: {
  selection: CADSelectionState
  /** Open the dialog that says what this node actually is. */
  onRelink: () => void
  /** Show/hide controls for the selected part, when the viewer offers them. */
  visibility?: CADPartTreeVisibility
}) {
  const navigate = useNavigate()
  const node = selection.selectedNode
  const group = selection.selectedGroup

  if (!node) {
    if (group) {
      // A group selection is several parts: linking and copying are one-part
      // operations, so the menu keeps those for a single part. It still can
      // navigate when the row itself names a part — an XREF/assembly row
      // carries its own candidate; a merged row can prove one from its leaves.
      // Mixed and synthetic rows have no page.
      const keys = new Set(selection.selectedNodeKeys)
      const nodes = selection.nodes.filter((candidate) =>
        keys.has(candidate.nodeKey),
      )
      const { total, uniformPart } = summarizeSelectionGroup(nodes)
      const uniformPlmPart =
        uniformPart !== null && isPlmPart(uniformPart) ? uniformPart : null
      // The group row's own candidate wins; fall back to a uniform member for
      // merged rows. A synthetic Local parts row has neither — but a bucket of
      // virtual leaves under one xref all share that xref as their owner.
      const groupPart =
        group.candidate ?? uniformPlmPart ?? uniformOwnerOf(nodes)
      // The target is the owner (not uniform instances of a part) when there
      // is no uniform PLM member but an owner still resolves: the selected
      // leaves are geometry inside the part, not occurrences of it.
      const ownerBased = uniformPlmPart === null && groupPart !== null
      const groupRoute = groupPart
        ? getItemDetailPath(groupPart.itemType, groupPart.itemId)
        : null
      return (
        <ContextMenuContent className="max-w-xs">
          <ContextMenuLabel className="truncate">
            {groupPart
              ? ownerBased
                ? groupPart.itemNumber
                : `${total} \u00D7 ${groupPart.itemNumber}`
              : group.label}
          </ContextMenuLabel>
          <ContextMenuSeparator />
          <ContextMenuItem disabled>
            <MousePointerClick className="mr-1.5 h-3.5 w-3.5" />
            {ownerBased
              ? `${selection.selectedNodeKeys.length} ${selection.selectedNodeKeys.length === 1 ? 'solid' : 'solids'} selected`
              : `${selection.selectedNodeKeys.length} parts selected`}
          </ContextMenuItem>
          {groupRoute && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                data-testid="cad-selection-group-open-new-tab"
                onClick={() =>
                  // noopener/noreferrer: the new tab must not get a handle back
                  // to this window through `opener`.
                  window.open(groupRoute, '_blank', 'noopener,noreferrer')
                }
              >
                <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
                Open in new tab
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="cad-selection-group-open"
                onClick={() => navigate({ to: groupRoute })}
              >
                <MousePointerClick className="mr-1.5 h-3.5 w-3.5" />
                Open
              </ContextMenuItem>
            </>
          )}
          {visibility && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                data-testid="cad-selection-group-hide"
                onClick={() => {
                  if (visibility.onHideMany) {
                    visibility.onHideMany(selection.selectedNodeKeys)
                  } else {
                    for (const key of selection.selectedNodeKeys) {
                      visibility.onHide(key)
                    }
                  }
                }}
              >
                <EyeOff className="mr-1.5 h-3.5 w-3.5" />
                Hide these parts
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="cad-selection-group-show-all"
                disabled={
                  visibility.hiddenNodeKeys.length === 0 &&
                  visibility.soloNodeKey === null
                }
                onClick={visibility.onShowAll}
              >
                <Eye className="mr-1.5 h-3.5 w-3.5" />
                Show all parts
              </ContextMenuItem>
            </>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            data-testid="cad-selection-group-clear-menu"
            onClick={() => selection.select(null)}
          >
            <X className="mr-1.5 h-3.5 w-3.5" />
            Clear selection
          </ContextMenuItem>
        </ContextMenuContent>
      )
    }
    return (
      <ContextMenuContent>
        <ContextMenuItem disabled>
          <MousePointerClick className="mr-1.5 h-3.5 w-3.5" />
          Click a part to select it
        </ContextMenuItem>
      </ContextMenuContent>
    )
  }

  // Only a real PLM item has a detail page. A virtual part (a row of the
  // drawing's own BOM) has geometry and a name, and no page to open — unless it
  // sits under a nested xref whose item the API resolved as its owner, in which
  // case the leaf opens the containing part.
  const plmPart = isPlmPart(node.part) ? node.part : null
  const bomRow = isBomRowPart(node.part) ? node.part : null
  const owner = node.owner ?? null
  const route = plmPart
    ? getItemDetailPath(plmPart.itemType, plmPart.itemId)
    : owner
      ? getItemDetailPath(owner.itemType, owner.itemId)
      : null
  // The Open label names what it opens: the node's own number for a PLM part
  // (the existing wording stays), the owner's number for a leaf under an xref.
  const openTarget = plmPart ? '' : owner ? ` ${owner.itemNumber}` : ''

  return (
    <ContextMenuContent className="max-w-xs">
      <ContextMenuLabel className="truncate">
        {plmPart
          ? plmPart.itemNumber
          : bomRow
            ? bomRowLabel(bomRow)
            : node.name}
      </ContextMenuLabel>
      <ContextMenuSeparator />

      {route ? (
        <>
          <ContextMenuItem
            data-testid="cad-selection-open-new-tab"
            onClick={() =>
              // noopener/noreferrer: the new tab must not get a handle back to
              // this window through `opener`.
              window.open(route, '_blank', 'noopener,noreferrer')
            }
          >
            <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
            Open{openTarget} in new tab
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="cad-selection-open"
            onClick={() => navigate({ to: route })}
          >
            <MousePointerClick className="mr-1.5 h-3.5 w-3.5" />
            Open{openTarget}
          </ContextMenuItem>
        </>
      ) : (
        <ContextMenuItem disabled>
          <HelpCircle className="mr-1.5 h-3.5 w-3.5" />
          {bomRow
            ? 'BOM row from the drawing - no PDM item'
            : node.resolution === 'excluded'
              ? 'Marked as not a BOM part'
              : 'No matching part in this BOM'}
        </ContextMenuItem>
      )}

      <ContextMenuSeparator />
      <ContextMenuItem onClick={onRelink}>
        <Link2 className="mr-1.5 h-3.5 w-3.5" />
        {plmPart ? 'Link to a different part...' : 'Link to a part...'}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => void copyLabel(node)}>
        <Copy className="mr-1.5 h-3.5 w-3.5" />
        Copy {plmPart ? 'part number' : bomRow ? 'BOM row' : 'CAD name'}
      </ContextMenuItem>
      {visibility && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem
            data-testid="cad-selection-show-only"
            onClick={() => visibility.onShowOnly(node.nodeKey)}
          >
            <Eye className="mr-1.5 h-3.5 w-3.5" />
            Show only this part
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="cad-selection-hide"
            onClick={() => visibility.onHide(node.nodeKey)}
          >
            <EyeOff className="mr-1.5 h-3.5 w-3.5" />
            Hide this part
          </ContextMenuItem>
          <ContextMenuItem
            data-testid="cad-selection-show-all"
            disabled={
              visibility.hiddenNodeKeys.length === 0 &&
              visibility.soloNodeKey === null
            }
            onClick={visibility.onShowAll}
          >
            <Eye className="mr-1.5 h-3.5 w-3.5" />
            Show all parts
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  )
}

/**
 * Put the part's identity on the clipboard — its item number where it is a PLM
 * item, the drawing's BOM row number where it is a virtual part, and the CAD's
 * own name where it resolved to neither, which is the string someone chasing an
 * unmatched node actually needs to search for.
 *
 * Failure is swallowed: `writeText` rejects on a page without clipboard
 * permission, and a menu item that throws into the console is worse than one
 * that quietly does nothing.
 */
async function copyLabel(node: CadModelNode): Promise<void> {
  const plmPart = isPlmPart(node.part) ? node.part : null
  const bomRow = isBomRowPart(node.part) ? node.part : null
  const text = plmPart
    ? plmPart.itemNumber
    : bomRow
      ? bomRow.number || bomRow.name
      : node.name
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // No clipboard access — nothing useful to say about it here.
  }
}
