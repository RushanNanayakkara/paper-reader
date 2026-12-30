; Inno Setup script for the Windows installer.
;   iscc /DAppVersion=1.16.1 packaging\installer.iss
; Installs per user (no admin rights needed) into %LOCALAPPDATA%\Programs\Paper Reader.
; The downloaded voice model lives in %LOCALAPPDATA%\PaperReader and is kept on uninstall
; unless the user ticks the option to remove it.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{6C1E8F2A-4B7D-4E8A-9C3F-2D5A7B9E1F40}
AppName=Paper Reader
AppVersion={#AppVersion}
AppPublisher=Rushan Nanayakkara
AppPublisherURL=https://github.com/RushanNanayakkara/paper-reader
DefaultDirName={localappdata}\Programs\Paper Reader
DefaultGroupName=Paper Reader
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=PaperReader-{#AppVersion}-windows-x64-setup
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\PaperReader.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
CloseApplications=yes
ChangesAssociations=yes

InfoBeforeFile=..\THIRD_PARTY_NOTICES.md

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Files]
Source: "..\dist\PaperReader\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\Paper Reader"; Filename: "{app}\PaperReader.exe"
Name: "{autodesktop}\Paper Reader"; Filename: "{app}\PaperReader.exe"; Tasks: desktopicon

; "Open with > Paper Reader" for PDFs, Markdown and text files. This only adds Paper Reader to the list;
; it never changes which app opens these files by default. (HKA = the current user for a per-user install.)
[Registry]
Root: HKA; Subkey: "Software\Classes\PaperReader.Document"; ValueType: string; ValueData: "Document for Paper Reader"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\PaperReader.Document\DefaultIcon"; ValueType: string; ValueData: "{app}\PaperReader.exe,0"
Root: HKA; Subkey: "Software\Classes\PaperReader.Document\shell\open\command"; ValueType: string; ValueData: """{app}\PaperReader.exe"" ""%1"""
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe"; ValueType: string; ValueName: "FriendlyAppName"; ValueData: "Paper Reader"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe\shell\open\command"; ValueType: string; ValueData: """{app}\PaperReader.exe"" ""%1"""
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe\SupportedTypes"; ValueType: string; ValueName: ".pdf"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe\SupportedTypes"; ValueType: string; ValueName: ".md"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe\SupportedTypes"; ValueType: string; ValueName: ".markdown"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe\SupportedTypes"; ValueType: string; ValueName: ".txt"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\Applications\PaperReader.exe\SupportedTypes"; ValueType: string; ValueName: ".docx"; ValueData: ""
Root: HKA; Subkey: "Software\Classes\.pdf\OpenWithProgids"; ValueType: string; ValueName: "PaperReader.Document"; ValueData: ""; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\.md\OpenWithProgids"; ValueType: string; ValueName: "PaperReader.Document"; ValueData: ""; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\.markdown\OpenWithProgids"; ValueType: string; ValueName: "PaperReader.Document"; ValueData: ""; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\.txt\OpenWithProgids"; ValueType: string; ValueName: "PaperReader.Document"; ValueData: ""; Flags: uninsdeletevalue
Root: HKA; Subkey: "Software\Classes\.docx\OpenWithProgids"; ValueType: string; ValueName: "PaperReader.Document"; ValueData: ""; Flags: uninsdeletevalue

[Run]
Filename: "{app}\PaperReader.exe"; Description: "Start Paper Reader"; Flags: nowait postinstall skipifsilent

[Code]
// An AI agent connected to Paper Reader runs paper-reader-mcp.exe from the app folder, which stops Windows
// replacing it. Stop those copies first; the agent's client starts it again when it next needs it.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Dir: String;
begin
  Result := '';
  Dir := AddBackslash(ExpandConstant('{app}'));
  StringChangeEx(Dir, '''', '''''', True);
  Exec('powershell.exe', '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-Process -Name paper-reader-mcp -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith(''' + Dir + ''', [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force"',
       '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{localappdata}\PaperReader')) then
    if MsgBox('Also delete the downloaded voice (about 340 MB) and Paper Reader''s settings?',
              mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(ExpandConstant('{localappdata}\PaperReader'), True, True, True);
end;
