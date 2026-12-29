$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot 'jev-use')
try {
    # Redirect from a file: piping from PowerShell is not reliable for a stdio server.
    $request = Join-Path ([IO.Path]::GetTempPath()) ('mcp-request-' + [guid]::NewGuid() + '.json')
    [IO.File]::WriteAllText($request, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' + "`n")
    try { $reply = cmd.exe /c "node .\start.mjs < `"$request`"" } finally { Remove-Item -LiteralPath $request -Force -ErrorAction SilentlyContinue }
    if ($LASTEXITCODE -ne 0) { throw 'MCP launcher failed.' }
    $json = $reply | ConvertFrom-Json
    foreach ($name in 'browse_website','operate_app','search_files_by_meaning','search_file_contents','network_probe','map_files','find_files','file_index_status','suggest_workflow','rank_results','diagnose_failure','judge_result','run_long_task','get_time','list_recent_calls','get_call_trace','list_directory','get_file_info','read_multiple_files','create_directory','copy_file','move_file','append_file','start_search','get_more_search_results','stop_search','list_searches','read_image','message_agents','pair_computers','tailscale_network','start_process','read_process_output','interact_with_process','list_sessions','force_terminate','list_processes','kill_process','restart_application','restart_status','visual_verify','visual_compare','visual_classify','visual_route','visual_grade','visual_find','visual_extract','visual_diff','visual_remember','visual_search','visual_contract','visual_wait','visual_watch','visual_asset','visual_redact','visual_capture','visual_contract_registry','visual_recipe','visual_watch_manage','read_text_in_image','visual_novelty','visual_handover','visual_memory_record','visual_retention','visual_sensitive','judge_candidates','judge_questions') {
        if ($name -notin $json.result.tools.name) { throw "Missing MCP tool $name" }
    }
    'PASS: Production MCP tool discovery.'
} finally { Pop-Location }
