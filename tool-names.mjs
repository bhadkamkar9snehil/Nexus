// What tools and servers were called up to 3.0, and what they are called now. Old names still arrive from other computers that have an
// older Nexus, from saved settings and from the run log.
export const RENAMED = {
  nexus_run_script: 'run_script', nexus_start_task: 'run_long_task', nexus_runs: 'list_runs',
  nexus_read_file: 'read_file', nexus_read_document: 'read_document', nexus_read_image: 'read_image', nexus_write_file: 'write_file',
  nexus_edit_file: 'edit_file', nexus_append_file: 'append_file', nexus_upload_file: 'upload_file', nexus_transfer_file: 'transfer_file',
  nexus_mail: 'message_agents', nexus_peers: 'pair_computers', nexus_tailscale: 'tailscale_network', nexus_webhooks: 'gitlab_webhooks', nexus_events: 'poll_events',
  nexus_time: 'get_time', nexus_build_diagram: 'build_diagram',
  nexus_get_recent_calls: 'list_recent_calls', nexus_get_trace: 'get_call_trace', nexus_review: 'review_my_calls',
  search_local: 'search_file_contents', jev_search_content: 'search_files_by_meaning', search_status: 'file_index_status',
  web_scrape: 'read_web_page', browser_read_page: 'read_browser_tab', jev_browse: 'browse_website', jev_desktop: 'operate_app',
  jev_ask: 'judge_questions', jev_semantic_judge: 'judge_candidates', jev_verify_result: 'judge_result', jev_rank_results: 'rank_results',
  jev_classify_failure: 'diagnose_failure', jev_select_workflow: 'suggest_workflow', jev_quality: 'judge_accuracy',
  visual_ocr: 'read_text_in_image',
};
const OLD = Object.fromEntries(Object.entries(RENAMED).map(([old, now]) => [now, old]));
export const currentName = name => Object.hasOwn(RENAMED, name) ? RENAMED[name] : name;
export const oldName = name => Object.hasOwn(OLD, name) ? OLD[name] : undefined;

/** The two servers as agents see them: mcp__computer__find_files, mcp__desktop__browser. */
export const SERVERS = { shared_jev: 'computer', shared_cua: 'desktop' };
/** Settings text whose permission rules name old servers or tools, with today's names. */
export const currentRules = text => text.replace(/\bmcp__(shared_jev|shared_cua)(?:__(\w+))?/g, (_, server, tool) => 'mcp__' + SERVERS[server] + (tool ? '__' + currentName(tool) : ''));
