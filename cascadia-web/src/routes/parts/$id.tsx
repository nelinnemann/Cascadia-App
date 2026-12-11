// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { createFileRoute, useNavigate, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import type { Part } from '@cascadia/commons/items/types/part'
import type { PartDetailTab } from '@/components/parts/PartDetail'
import type { ItemDeleteIntent } from '@/components/items/itemBranchActions'
import { PartDetail } from '@/components/parts/PartDetail'
import { useErrorHandler } from '@/hooks/useErrorHandler'
import { entityQuery, useResourceMutation } from '@/query'
import { apiFetch } from '@/api/client'
import { deleteItemByIntent } from '@/components/items/itemBranchActions'

// Search schema for version context URL params and tab
const partDetailSearchSchema = z.object({
  branch: z.string().uuid().optional(),
  tag: z.string().uuid().optional(),
  commit: z.string().uuid().optional(),
  // A string, not the enum: a module's tab is not in core's list.
  tab: z.string().max(64).optional().default('details'),
})

export const Route = createFileRoute('/parts/$id')({
  component: PartDetailPage,
  validateSearch: partDetailSearchSchema,
  loader: ({ context: { queryClient }, params }) =>
    queryClient.ensureQueryData(entityQuery<Part>('parts', params.id, 'part')),
})

function PartDetailPage() {
  const router = useRouter()
  const navigate = useNavigate()
  const { showSuccess } = useErrorHandler()
  const { id } = Route.useParams()
  const { data: part } = useQuery(entityQuery<Part>('parts', id, 'part'))
  const search = Route.useSearch()

  // A design-local usage copy is a reference, not a second source of truth: its
  // files and revisions belong to the definition at the end of the usage_of
  // chain. Opening the copy by id (a BOM/tree link, a search hit, a bookmarked
  // URL) resolves to that definition instead of showing a duplicate part page.
  // The owner's page already carries the "used by" contexts. A missing parent
  // (orphan copy) falls through to the old page so existing bad data stays
  // inspectable until it is repaired.
  const copyOfId = part?.usageOf
  const definitionQuery = useQuery({
    ...entityQuery<Part>('parts', copyOfId ?? '', 'part'),
    enabled: Boolean(copyOfId),
    retry: false,
  })
  useEffect(() => {
    const definitionId = definitionQuery.data?.id
    if (!copyOfId || !definitionId) return
    navigate({
      to: '/parts/$id',
      params: { id: definitionId },
      // The copy's branch/tag/commit are its design's context, not necessarily
      // the definition's; only the tab travels with the redirect.
      search: { tab: search.tab },
      replace: true,
    })
  }, [copyOfId, definitionQuery.data?.id, navigate, search.tab])

  const save = useResourceMutation({
    mutationFn: (updated: Part) =>
      apiFetch(`/api/v1/parts/${updated.id}`, {
        method: 'PUT',
        body: JSON.stringify(updated),
      }),
    invalidates: ['parts'],
    onSuccess: (_data, updated) => {
      showSuccess(
        'Part updated',
        `${updated.itemNumber} has been updated successfully`,
      )
    },
  })

  // Delete means three different things depending on the selected version
  // context. Main deletes the Part itself, a workspace records a branch
  // deletion, and an ECO removes the Part from reviewed scope while
  // explicitly discarding its working copy and checkout.
  const remove = useResourceMutation({
    mutationFn: ({
      deleted,
      intent,
    }: {
      deleted: Part
      intent: ItemDeleteIntent
    }) =>
      deleteItemByIntent({
        itemId: deleted.id!,
        mainDeletePath: `/api/v1/parts/${deleted.id}`,
        intent,
      }),
    invalidates: ['parts', 'change-orders'],
    onSuccess: (_data, { deleted, intent }) => {
      if (intent.kind === 'change-order') {
        showSuccess(
          'Part removed from ECO',
          `${deleted.itemNumber} is no longer an affected item`,
        )
        return
      }

      showSuccess(
        intent.kind === 'branch' ? 'Branch deletion recorded' : 'Part deleted',
        intent.kind === 'branch'
          ? `${deleted.itemNumber} has been deleted on this branch`
          : `${deleted.itemNumber} has been deleted`,
      )
      navigate({ to: '/parts' })
    },
  })

  if (!part) return null

  // Wait for the owner lookup (or a definitive 404) before painting the copy
  // page; the effect above replaces the URL with the definition's.
  if (copyOfId && !definitionQuery.data && !definitionQuery.isError) return null

  const handleSave = async (updatedPart: Part) => {
    if (!part.id) return
    await save.mutateAsync(updatedPart)
  }

  const handleDelete = async (intent: ItemDeleteIntent) => {
    if (!part.id) return
    await remove.mutateAsync({ deleted: part, intent })
  }

  const handleCancel = () => {
    navigate({ to: '/parts' })
  }

  const handleTabChange = (tab: PartDetailTab) => {
    router.navigate({
      to: '/parts/$id',
      params: { id: part.id ?? '' },
      search: {
        ...search,
        tab,
      },
      replace: true,
    })
  }

  return (
    <PartDetail
      part={part}
      onSave={handleSave}
      onDelete={handleDelete}
      onCancel={handleCancel}
      activeTab={search.tab}
      onTabChange={handleTabChange}
    />
  )
}
