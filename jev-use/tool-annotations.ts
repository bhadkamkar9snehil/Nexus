import type { ToolDefinition } from './tool-registry.js';

/** What a tool can do, for clients that ask the user before a risky call (MCP tool annotations). */
export type Annotations = { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: boolean };
const words = (text: string) => text.trim().split(/\s+/);

/** Changes nothing on any computer. */
const READS = words(`build_diagram suggest_workflow rank_results diagnose_failure judge_result file_index_status
  read_process_output list_sessions list_processes restart_status poll_events find_files search_files_by_meaning search_file_contents read_file
  read_document network_probe read_web_page read_browser_tab visual_verify visual_compare visual_classify visual_route visual_grade
  visual_find visual_diff visual_search visual_contract visual_wait visual_watch read_text_in_image visual_novelty judge_candidates get_time
  list_recent_calls get_call_trace review_my_calls list_directory get_file_info read_multiple_files get_more_search_results list_searches
  read_image judge_questions list_runs safari_read query_data wait_for find_session`);
/** Adds something new and never replaces or removes what is there. */
const ADDS = words(`map_files upload_file visual_extract visual_remember visual_asset visual_redact visual_capture visual_contract_registry
  visual_recipe visual_sensitive visual_handover visual_memory_record visual_retention visual_watch_manage create_directory copy_file
  append_file start_search stop_search judge_accuracy message_agents show_to_user`);
/** Can replace, remove or end something, or run what the caller gives it. */
const CHANGES = words(`start_process run_long_task interact_with_process force_terminate pair_computers tailscale_network gitlab_webhooks kill_process
  restart_application write_file transfer_file edit_file browse_website playwright operate_app move_file
  run_script safari replace_in_files run_sql change_files`);
/** Reaches beyond this computer: the web, another service, or whatever the given command reaches. */
const OUTSIDE = new Set(words(`suggest_workflow rank_results diagnose_failure judge_result search_files_by_meaning judge_questions judge_accuracy
  judge_candidates browse_website playwright operate_app find_files network_probe read_web_page read_browser_tab visual_verify visual_compare visual_classify
  visual_route visual_grade visual_find visual_extract visual_search visual_contract visual_wait visual_watch visual_watch_manage visual_recipe
  visual_contract_registry visual_handover message_agents pair_computers tailscale_network run_script start_process run_long_task
  interact_with_process safari safari_read run_sql wait_for change_files`));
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
