; Inno Setup script for the Windows installer.
;   iscc /DAppVersion=1.3.0 packaging\installer.iss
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

InfoBeforeFile=..\THIRD_PARTY_NOTICES.md

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: unchecked

[Files]
Source: "..\dist\PaperReader\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\Paper Reader"; Filename: "{app}\PaperReader.exe"
Name: "{autodesktop}\Paper Reader"; Filename: "{app}\PaperReader.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\PaperReader.exe"; Description: "Start Paper Reader"; Flags: nowait postinstall skipifsilent

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{localappdata}\PaperReader')) then
    if MsgBox('Also delete the downloaded voice (about 340 MB) and Paper Reader''s settings?',
              mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(ExpandConstant('{localappdata}\PaperReader'), True, True, True);
end;
