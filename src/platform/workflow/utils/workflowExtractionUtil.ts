/**
 * Utilities for extracting workflows from different sources
 * Supports both job-based and asset-based workflow extraction
 */

import type { AssetItem } from '@comfyorg/assets-core/schema'
import { validateComfyWorkflow } from '@comfyorg/graph-model/workflowSchema'
import type { ComfyWorkflowJSON } from '@comfyorg/graph-model/workflowSchema'

import { useFeatureFlags } from '@/composables/useFeatureFlags'
import { getOutputAssetMetadata } from '@/platform/assets/types/outputAssetMetadata'
import {
  getAssetContentId,
  getAssetFileUrl,
  getAssetUrl,
} from '@/platform/assets/utils/assetUrlUtil'
import { isCloud } from '@/platform/distribution/types'
import {
  getJobApiPrompt,
  getJobDetail,
  getJobWorkflow,
} from '@/platform/queue/services/jobOutputCache'
import { api } from '@/scripts/api'
import { getWorkflowDataFromFile } from '@/scripts/metadata/parser'
import { parseJsonWithNonFinite } from '@/utils/jsonUtil'

function fetchAssetFile(asset: AssetItem): Promise<Response> {
  if (isCloud && asset.hash) {
    return api.fetchApi(`/assets/${getAssetContentId(asset)}/content`)
  }
  return fetch(isCloud ? getAssetUrl(asset) : getAssetFileUrl(asset))
}

async function readEmbeddedWorkflow(
  asset: AssetItem,
): Promise<ComfyWorkflowJSON | null> {
  try {
    const response = await fetchAssetFile(asset)
    if (!response.ok) return null

    const blob = await response.blob()
    const file = new File([blob], asset.name, { type: blob.type })
    const workflow = (await getWorkflowDataFromFile(file))?.workflow
    if (!workflow) return null

    return typeof workflow === 'string'
      ? parseJsonWithNonFinite<ComfyWorkflowJSON>(workflow)
      : (workflow as ComfyWorkflowJSON)
  } catch (error) {
    console.error('Failed to extract workflow from asset:', error)
    return null
  }
}

/**
 * Extract an asset's workflow from its job, or from the file itself when there
 * is no job to read.
 */
export async function extractWorkflowFromAsset(asset: AssetItem): Promise<{
  workflow: ComfyWorkflowJSON | null
  filename: string
}> {
  const filename = asset.name.replace(/\.[^/.]+$/, '.json')
  const jobId = getOutputAssetMetadata(asset.user_metadata)?.jobId
  if (!jobId) return { workflow: await readEmbeddedWorkflow(asset), filename }

  const workflow = await getJobWorkflow(jobId)
  if (workflow) return { workflow, filename }

  if (useFeatureFlags().flags.lineagePanelEnabled) {
    return { workflow: await readEmbeddedWorkflow(asset), filename }
  }
  if (isCloud || (await getJobDetail(jobId))) {
    return { workflow: null, filename }
  }

  const embedded = await readEmbeddedWorkflow(asset)
  return {
    workflow: embedded && (await validateComfyWorkflow(embedded)),
    filename,
  }
}

/**
 * Extract the API-format graph stored for an output asset's job
 *
 * Only jobs submitted through the API expose one, so this is the fallback for
 * assets whose job embeds no editor workflow. The graph is returned
 * unvalidated — callers gate it with `app.isApiJson` before loading it.
 *
 * @param asset The asset item to extract the API graph from
 * @returns The stored API-format graph, or undefined when there is none
 */
export async function extractApiPromptFromAsset(
  asset: AssetItem,
): Promise<unknown> {
  const metadata = getOutputAssetMetadata(asset.user_metadata)
  if (!metadata?.jobId) return undefined

  return await getJobApiPrompt(metadata.jobId)
}

/**
 * Check if a file format supports embedded workflow metadata
 * Useful for UI to show/hide workflow-related options
 *
 * @param filename The filename to check
 * @returns true if the format can contain workflow metadata
 *
 * @example
 * supportsWorkflowMetadata('image.png') // true
 * supportsWorkflowMetadata('image.jpg') // false
 */
export function supportsWorkflowMetadata(filename: string): boolean {
  const lower = filename.toLowerCase()
  return (
    lower.endsWith('.png') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.flac') ||
    lower.endsWith('.json')
  )
}
