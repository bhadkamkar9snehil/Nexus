$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot 'jev-use')
try {
    # Redirect from a file: piping from PowerShell is not reliable for a stdio server.
    $request = Join-Path ([IO.Path]::GetTempPath()) ('mcp-request-' + [guid]::NewGuid() + '.json')
    [IO.File]::WriteAllText($request, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' + "`n")
    try { $reply = cmd.exe /c "node .\start.mjs < `"$request`"" } finally { Remove-Item -LiteralPath $request -Force -ErrorAction SilentlyContinue }
    if ($LASTEXITCODE -ne 0) { throw 'MCP launcher failed.' }
    $json = $reply | ConvertFrom-Json
    foreach ($name in 'jev_browse','jev_desktop','jev_search_content','search_local','network_probe','map_files','find_files','search_status','jev_select_workflow','jev_rank_results','jev_classify_failure','jev_verify_result','nexus_start_task','nexus_time','nexus_get_recent_calls','nexus_get_trace','list_directory','get_file_info','read_multiple_files','create_directory','copy_file','move_file','nexus_append_file','start_search','get_more_search_results','stop_search','list_searches','nexus_read_image','nexus_mail','nexus_peers','nexus_tailscale','start_process','read_process_output','interact_with_process','list_sessions','force_terminate','list_processes','kill_process','restart_application','restart_status','visual_verify','visual_compare','visual_classify','visual_route','visual_grade','visual_find','visual_extract','visual_diff','visual_remember','visual_search','visual_contract','visual_wait','visual_watch','visual_asset','visual_redact','visual_capture','visual_contract_registry','visual_recipe','visual_watch_manage','visual_ocr','visual_novelty','visual_handover','visual_memory_record','visual_retention','visual_sensitive','jev_semantic_judge','jev_ask') {
        if ($name -notin $json.result.tools.name) { throw "Missing MCP tool $name" }
    }
    'PASS: Production MCP tool discovery.'
} finally { Pop-Location }
