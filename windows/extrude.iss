; Instalador nativo de Extrude para Windows (sin Docker ni permisos de administrador)
; Compilar con Inno Setup 6: iscc windows\extrude.iss

#ifndef AppVersion
  #define AppVersion "1.0.1"
#endif

[Setup]
AppId={{8D6B4C72-3E49-4F91-B9A0-5A2E1C9D4F11}
AppName=Extrude
AppVersion={#AppVersion}
AppPublisher=Extrude
DefaultDirName={localappdata}\Programs\Extrude
DefaultGroupName=Extrude
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir=..\dist-installer
OutputBaseFilename=Extrude-Setup-{#AppVersion}
SetupIconFile=..\dist-desktop\extrude.ico
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"

[Tasks]
Name: "desktopicon"; Description: "Crear acceso directo en el Escritorio"; GroupDescription: "Accesos directos:"

[Files]
Source: "..\dist-desktop\extrude-desktop\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Extrude"; Filename: "{app}\extrude-desktop.exe"
Name: "{group}\Desinstalar Extrude"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Extrude"; Filename: "{app}\extrude-desktop.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\extrude-desktop.exe"; Description: "Abrir Extrude ahora"; Flags: nowait postinstall skipifsilent
