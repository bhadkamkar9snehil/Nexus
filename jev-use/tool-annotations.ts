import type { ToolDefinition } from './tool-registry.js';

/** What a tool can do, for clients that ask the user before a risky call (MCP tool annotations). */
export type Annotations = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
const words = (text: string) => text.trim().split(/\s+/);

/** Changes nothing on any computer. */
const READS = words(`nexus_build_diagram jev_select_workflow jev_rank_results jev_classify_failure jev_verify_result search_status
  read_process_output list_sessions list_processes restart_status nexus_events find_files jev_search_content search_local nexus_read_file
  nexus_read_document network_probe web_scrape browser_read_page visual_verify visual_compare visual_classify visual_route visual_grade
  visual_find visual_diff visual_search visual_contract visual_wait visual_watch visual_ocr visual_novelty jev_semantic_judge nexus_time
  nexus_get_recent_calls nexus_get_trace nexus_review list_directory get_file_info read_multiple_files get_more_search_results list_searches
  nexus_read_image jev_ask nexus_runs safari_read`);
/** Adds something new and never replaces or removes what is there. */
const ADDS = words(`map_files nexus_upload_file visual_extract visual_remember visual_asset visual_redact visual_capture visual_contract_registry
  visual_recipe visual_sensitive visual_handover visual_memory_record visual_retention visual_watch_manage create_directory copy_file
  nexus_append_file start_search stop_search jev_quality nexus_mail`);
/** Can replace, remove or end something, or run what the caller gives it. */
const CHANGES = words(`start_process nexus_start_task interact_with_process force_terminate nexus_peers nexus_webhooks kill_process
  restart_application nexus_write_file nexus_transfer_file nexus_edit_file jev_browse jev_desktop nexus_workflow nexus_fleet move_file
  nexus_run_script safari`);
/** Reaches beyond this computer: the web, another service, or whatever the given command reaches. */
const OUTSIDE = new Set(words(`jev_select_workflow jev_rank_results jev_classify_failure jev_verify_result jev_search_content jev_ask jev_quality
  jev_semantic_judge jev_browse jev_desktop find_files network_probe web_scrape browser_read_page visual_verify visual_compare visual_classify
  visual_route visual_grade visual_find visual_extract visual_search visual_contract visual_wait visual_watch visual_watch_manage visual_recipe
  visual_contract_registry visual_handover nexus_mail nexus_peers nexus_fleet nexus_workflow nexus_run_script start_process nexus_start_task
  interact_with_process safari safari_read`));
const REPEATABLE = new Set(words('create_directory stop_search force_terminate'));

const kinds = new Map<string, 'reads' | 'adds' | 'changes'>([
  ...READS.map(name => [name, 'reads'] as const), ...ADDS.map(name => [name, 'adds'] as const), ...CHANGES.map(name => [name, 'changes'] as const),
]);

export function annotationsOf(name: string): Annotations | undefined {
  const kind = kinds.get(name), openWorldHint = OUTSIDE.has(name);
  if (!kind) return undefined;
  if (kind === 'reads') return { readOnlyHint: true, openWorldHint };
  return { readOnlyHint: false, destructiveHint: kind === 'changes', idempotentHint: REPEATABLE.has(name), openWorldHint };
}
export const annotated = <T extends Pick<ToolDefinition, 'name'>>(tool: T) => ({ ...tool, annotations: annotationsOf(tool.name) });
