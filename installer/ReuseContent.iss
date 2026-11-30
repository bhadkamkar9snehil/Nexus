// Only enable after successful takeover of a registered installation.
var
  ContentManifest: TStringList;
  ReuseCount: Integer;

procedure InitializeReuse(Eligible: Boolean);
begin
  if not Eligible then Exit;
  ExtractTemporaryFile('.install-content.sha256');
  ContentManifest := TStringList.Create;
  ContentManifest.LoadFromFile(ExpandConstant('{tmp}\.install-content.sha256'));
  ContentManifest.Sorted := True;
end;

function NeedsContentInstall: Boolean;
var Target, Root, Relative, Entry: String;
begin
  Result := True;
  if ContentManifest = nil then Exit;
  Target := ExpandConstant(CurrentFileName);
  Root := AddBackslash(ExpandConstant('{app}'));
  if CompareText(Copy(Target, 1, Length(Root)), Root) <> 0 then Exit;
  if not FileExists(Target) then Exit;
  Relative := Lowercase(Copy(Target, Length(Root) + 1, Length(Target)));
  try
    Entry := Relative + '=' + Lowercase(GetSHA256OfFile(Target));
    Result := ContentManifest.IndexOf(Entry) < 0;
    if not Result then ReuseCount := ReuseCount + 1;
  except
    // An unreadable or locked file must follow the existing replacement path.
    Result := True;
  end;
end;

procedure DeinitializeSetup;
begin
  if ContentManifest <> nil then ContentManifest.Free;
end;
