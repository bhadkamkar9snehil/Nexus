#ifndef PayloadDir
  #error PayloadDir must point to the complete staged harness
#endif
#ifndef OutputDir
  #error OutputDir must point to the installer output directory
#endif
#ifndef Version
  #error Version is required
#endif

[Setup]
AppId={{E41F1F1C-57B8-49BB-B11D-79DC2A9A0622}
AppName=Nexus Harness
AppVersion={#Version}
AppPublisher=Nexus Harness
DefaultDirName={userdocs}\Nexus Harness
DefaultGroupName=Nexus Harness
OutputDir={#OutputDir}
OutputBaseFilename=Nexus-Harness-Setup-{#Version}-windows-x64
SetupIconFile=..\desktop\Assets\Nexus.ico
UninstallDisplayIcon={app}\Nexus.Desktop.exe
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
WizardStyle=modern
; Half the size of zip/1. Uploading the installer takes far longer than compressing it.
; Small blocks are compressed in parallel: 13 seconds instead of 37, for 5% more size.
Compression=lzma2/fast
SolidCompression=yes
LZMAUseSeparateProcess=yes
LZMADictionarySize=4096
LZMABlockSize=8192
LZMANumBlockThreads=10
CloseApplications=yes
; Preflight stops the Nexus processes and ReleaseFileLock moves locked libraries aside, so only programs are checked for other users.
CloseApplicationsFilter=*.exe
SetupLogging=yes

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Shortcuts:"; Flags: unchecked
Name: "optionalbrowser"; Description: "Install Google Chrome if no supported browser exists (requires internet)"; GroupDescription: "Optional setup:"; Flags: unchecked
Name: "optionalsearch"; Description: "Install UFFS search service (may request administrator approval)"; GroupDescription: "Optional setup:"; Flags: unchecked

[Files]
; First, so Setup can extract its helper without unpacking everything before it.
Source: "{#PayloadDir}\payload.sha256"; Flags: dontcopy
Source: "{#PayloadDir}\Nexus.Setup.exe"; Flags: dontcopy
; The windowless update helper is Setup with one changed header field. Both come from the copy that is already unpacked.
Source: "{tmp}\Nexus.Setup.exe"; DestDir: "{app}"; Flags: external ignoreversion; Check: NeedsFile; BeforeInstall: ReleaseFileLock
Source: "{tmp}\Nexus.Setup.exe"; DestDir: "{app}"; DestName: "Nexus.UpdateHelper.exe"; Flags: external ignoreversion; Check: NeedsFile; BeforeInstall: ReleaseFileLock; AfterInstall: MakeWindowless
; An update skips files that did not change. Each group is compressed on its own, so an unchanged group is not even unpacked.
Source: "{#PayloadDir}\*.dll"; DestDir: "{app}"; Excludes: "Nexus.*"; Flags: ignoreversion restartreplace solidbreak; Check: NeedsFile; BeforeInstall: ReleaseFileLock
Source: "{#PayloadDir}\runtime\*"; DestDir: "{app}\runtime"; Flags: ignoreversion recursesubdirs restartreplace solidbreak; Check: NeedsFile; BeforeInstall: ReleaseFileLock
Source: "{#PayloadDir}\jev-use\node_modules\*"; DestDir: "{app}\jev-use\node_modules"; Flags: ignoreversion recursesubdirs restartreplace solidbreak; Check: NeedsFile; BeforeInstall: ReleaseFileLock
Source: "{#PayloadDir}\Nexus.*.dll"; DestDir: "{app}"; Flags: ignoreversion restartreplace solidbreak; Check: NeedsFile; BeforeInstall: ReleaseFileLock
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs restartreplace; Excludes: "\desktop,\installer,\.git*,\*.dll,\runtime,\jev-use\node_modules,\Nexus.Setup.exe,\Nexus.UpdateHelper.exe"; Check: NeedsFile; BeforeInstall: ReleaseFileLock

[InstallDelete]
Type: files; Name: "{app}\monitor.html"
Type: files; Name: "{app}\.monitor-session"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\jev-use\node_modules"

[Icons]
Name: "{group}\Nexus Harness"; Filename: "{app}\Nexus.Desktop.exe"; WorkingDir: "{app}"; AppUserModelID: "Nexus.Harness"; AppUserModelToastActivatorCLSID: "E62E3398-958A-4A2A-8D4A-DA27675F96AC"
Name: "{autodesktop}\Nexus Harness"; Filename: "{app}\Nexus.Desktop.exe"; WorkingDir: "{app}"; AppUserModelID: "Nexus.Harness"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Nexus Harness"; ValueData: """{app}\Nexus.Desktop.exe"""; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\Nexus.Harness"; ValueType: string; ValueName: "DisplayName"; ValueData: "Nexus"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\nexus-harness"; ValueType: string; ValueData: "URL:Nexus"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\nexus-harness"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\nexus-harness\DefaultIcon"; ValueType: string; ValueData: """{app}\Nexus.Desktop.exe"",0"
Root: HKCU; Subkey: "Software\Classes\nexus-harness\shell\open\command"; ValueType: string; ValueData: """{app}\Nexus.Desktop.exe"" ""%1"""

[Run]
Filename: "{app}\Nexus.Desktop.exe"; Description: "Open Nexus Harness"; Flags: nowait postinstall skipifsilent; Check: SetupCompleted

[Code]
var
  Provisioned: Boolean;
  Unchanged: TStringList;

function NeedsFile: Boolean;
var Name: String; Index: Integer;
begin
  Result := True;
  if Unchanged = nil then Exit;
  Name := CurrentFileName;
  if CompareText(Copy(Name, 1, 6), '{app}\') <> 0 then Exit;
  Result := not Unchanged.Find(Copy(Name, 7, Length(Name)), Index);
end;

// Without the list, for example when it cannot be made, every file is written.
procedure FindUnchangedFiles;
var ResultCode: Integer; ListFile: String;
begin
  ExtractTemporaryFile('payload.sha256');
  ListFile := ExpandConstant('{tmp}\nexus-unchanged.txt');
  if Exec(ExpandConstant('{tmp}\Nexus.Setup.exe'), 'compare "' + ExpandConstant('{app}') + '" "' + ExpandConstant('{tmp}\payload.sha256') + '" "' + ListFile + '"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0) then begin
    Unchanged := TStringList.Create;
    Unchanged.LoadFromFile(ListFile);
    Unchanged.Sorted := True;
    Log(IntToStr(Unchanged.Count) + ' files did not change.');
  end else Log('Unchanged files were not determined; installing all files.');
end;

function SetupCompleted: Boolean;
begin
  Result := Provisioned;
end;

procedure ReleaseFileLock;
var Target, Backup, Ext: String; ResultCode: Integer;
begin
  Target := ExpandConstant(CurrentFileName);
  if not FileExists(Target) then Exit;
  Ext := Lowercase(ExtractFileExt(Target));
  if (Ext <> '.dll') and (Ext <> '.exe') and (Ext <> '.node') then Exit;
  if DeleteFile(Target) then Exit;
  Backup := Target + '.nexus-old.' + GetDateTimeString('yyyymmddhhnnss', #0, #0);
  if not RenameFile(Target, Backup) then begin
    Exec(ExpandConstant('{tmp}\Nexus.Setup.exe'),
      'preflight "' + ExpandConstant('{app}') + '" "' + ExpandConstant('{tmp}\nexus-preflight-lock.txt') + '"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    if not DeleteFile(Target) then
      RenameFile(Target, Backup);
  end;
end;

procedure MakeWindowless;
var ResultCode: Integer;
begin
  if not Exec(ExpandConstant('{tmp}\Nexus.Setup.exe'), 'windowless "' + ExpandConstant(CurrentFileName) + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    RaiseException('The windowless update helper could not be made.');
end;

// A copied application is not a successful installation until setup passes.
// Return a failure status to scheduled and silent updaters when provisioning fails.
function GetCustomSetupExitCode: Integer;
begin
  if Provisioned then Result := 0 else Result := 1;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var ResultCode: Integer; ResultFile, Params: String; Detail: AnsiString;
begin
  Result := '';
  WizardForm.StatusLabel.Caption := 'Preparing the existing Nexus installation...';
  Log('Nexus preflight started.');
  ExtractTemporaryFile('Nexus.Setup.exe');
  ResultFile := ExpandConstant('{tmp}\nexus-preflight.txt');
  DeleteFile(ResultFile);
  Params := 'preflight "' + ExpandConstant('{app}') + '" "' + ResultFile + '"';
  if not Exec(ExpandConstant('{tmp}\Nexus.Setup.exe'), Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    Result := 'Nexus could not start its installation helper.'
  else begin
    // Elevate only takeover, so per-user setup still runs as the original user.
    if (ResultCode = 5) and (not WizardSilent) then begin
      if SuppressibleTaskDialogMsgBox('Nexus Setup needs administrator approval',
        'Windows blocked access to the existing Nexus monitor task. Run the setup helper as administrator to transfer that task and continue this installation.',
        mbConfirmation, MB_YESNO, ['Run as administrator', 'Cancel update'], IDYES, IDNO) = IDYES then begin
        Params := 'preflight "' + ExpandConstant('{app}') + '" --elevated';
        if not ShellExec('runas', ExpandConstant('{tmp}\Nexus.Setup.exe'),
          Params, ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) then begin
          Result := 'Administrator approval was not granted. Nexus Setup did not transfer the monitor task.';
          Exit;
        end;
        if ResultCode <> 0 then begin
          Result := 'The administrator retry could not transfer the Nexus monitor. Check %LOCALAPPDATA%\Nexus\setup.log.';
          Exit;
        end;
      end else begin
        Result := 'The update was canceled before transferring the monitor task.';
        Exit;
      end;
    end;
    if ResultCode <> 0 then begin
      if LoadStringFromFile(ResultFile, Detail) then Result := String(Detail)
      else Result := 'Nexus could not verify the installation folder.';
    end;
  end;
end;

procedure RemoveOldUpdateTask(Name: String);
var ResultCode: Integer;
begin
  Exec(ExpandConstant('{sys}\schtasks.exe'), '/Delete /F /TN "' + Name + '"', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var ResultCode: Integer; Params: String;
begin
  if CurStep = ssInstall then begin
    WizardForm.StatusLabel.Caption := 'Stopping Nexus components for the update...';
    Log('Nexus file deployment preflight started.');
    Params := 'preflight "' + ExpandConstant('{app}') + '" "' + ExpandConstant('{tmp}\nexus-preflight-install.txt') + '"';
    if not Exec(ExpandConstant('{tmp}\Nexus.Setup.exe'), Params, '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then RaiseException('Nexus installation preflight could not start.');
    if ResultCode <> 0 then RaiseException('Nexus installation preflight failed. Check setup.log.');
    WizardForm.StatusLabel.Caption := 'Installing Nexus files...';
    FindUnchangedFiles;
    Log('Nexus file deployment started.');
  end;
  if CurStep = ssPostInstall then begin
    Log('Nexus file deployment finished. Provisioning started.');
    // Leftovers of the former two-kinds-of-install updater. Setup is elevated here, so it can remove them.
    RegDeleteKeyIncludingSubkeys(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{E41F1F1C-57B8-49BB-B11D-79DC2A9A0622}_is1');
    RemoveOldUpdateTask('Nexus-AutoUpdate-Install');
    RemoveOldUpdateTask('Nexus-Update-' + GetUserNameString + '-admin');
    RemoveOldUpdateTask('Nexus-Update-' + GetUserNameString + '-user');
    WizardForm.StatusLabel.Caption := 'Starting Nexus and verifying the monitor...';
    Params := 'provision "' + ExpandConstant('{app}') + '"';
    if not WizardSilent then begin
      if IsTaskSelected('optionalbrowser') then Params := Params + ' --browser';
      if IsTaskSelected('optionalsearch') then Params := Params + ' --search';
    end;
    // SuppressibleMsgBox, not MsgBox: a silent install (the updater, an agent) must never wait for a click that nobody sees.
    if not Exec(ExpandConstant('{app}\Nexus.Setup.exe'), Params, ExpandConstant('{sys}'), SW_HIDE, ewWaitUntilTerminated, ResultCode) then
      SuppressibleMsgBox('Nexus files were copied, but setup did not start. Retry with Nexus Settings > Set up or repair. Check %LOCALAPPDATA%\Nexus\setup.log. The installer reports failure.', mbError, MB_OK, IDOK)
    else if ResultCode <> 0 then
      SuppressibleMsgBox('Nexus files were copied, but setup failed. Close Nexus and select Settings > Set up or repair. Check %LOCALAPPDATA%\Nexus\setup.log. Your data remains intact. The installer reports failure.', mbError, MB_OK, IDOK)
    else begin
      Provisioned := True;
      if WizardSilent then
        // The updater starts Setup elevated, so ExecAsOriginalUser would give the window administrator rights. The running Explorer
        // opens it with the user's normal rights; otherwise nothing can be dropped on it.
        Exec(ExpandConstant('{win}\explorer.exe'), '"' + ExpandConstant('{app}\Nexus.Desktop.exe') + '"', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
    end;
  end;
end;
