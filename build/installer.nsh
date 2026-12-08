; Spectretta keeps the original upgrade GUID and user profile.
!include LogicLib.nsh
!include FileFunc.nsh

!macro runShortcutHelper MODE
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=Spectretta-shortcuts.ps1 "${PROJECT_DIR}\scripts\install-shortcuts.ps1"
  ; 32-bit PowerShell cannot reliably read the image path of a 64-bit Electron process.
  StrCpy $R9 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    StrCpy $R9 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToLog '"$R9" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Spectretta-shortcuts.ps1" -Mode ${MODE} -InstallRoot "$INSTDIR" -Desktop "$DESKTOP" -Programs "$SMPROGRAMS" -Startup "$SMSTARTUP"'
  Pop $R0
  ${If} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "无法更新此安装目录的进程或快捷方式。请退出桌宠，检查权限后重试。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

!ifndef BUILD_UNINSTALLER
Var AipetDisableHandoff
Var SpectrettaLegacyCommand
Var SpectrettaLegacyKey
Var SpectrettaLegacyUninstaller

Function .onInstFailed
  ${If} $SpectrettaLegacyCommand != ""
    WriteRegStr SHELL_CONTEXT "$SpectrettaLegacyKey" UninstallString "$SpectrettaLegacyCommand"
  ${EndIf}
FunctionEnd
!endif

!macro customCheckAppRunning
  DetailPrint "正在检查此安装目录下运行的桌宠…"
  !insertmacro runShortcutHelper Stop

  !ifndef BUILD_UNINSTALLER
    ; Earlier uninstallers use WMI or terminate by executable name. Only bypass one
    ; registered to this exact legacy installation. Keep the registration on failure.
    ReadRegStr $R1 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $R1 == $INSTDIR
    ${AndIf} ${FileExists} "$INSTDIR\resources\app.asar"
      ReadRegStr $R1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ${If} $R1 != ""
        !insertmacro GetInQuotes $R2 "$R1"
        ${If} $R2 == "$INSTDIR\Uninstall AI桌宠.exe"
        ${OrIf} $R2 == "$INSTDIR\Uninstall AI 桌宠.exe"
        ${OrIf} $R2 == "$INSTDIR\Uninstall ToolPerch.exe"
          StrCpy $SpectrettaLegacyUninstaller $R2
          StrCpy $SpectrettaLegacyCommand $R1
          StrCpy $SpectrettaLegacyKey "${UNINSTALL_REGISTRY_KEY}"
          DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
!macro customInit
  StrCpy $AipetDisableHandoff 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/NOHANDOFF" $R1
  ${IfNot} ${Errors}
    StrCpy $AipetDisableHandoff 1
  ${EndIf}
!macroend

!macro customInstall
  StrCpy $SpectrettaLegacyCommand ""
  !insertmacro runShortcutHelper Migrate
  SetOutPath "$INSTDIR"
  ${If} $SpectrettaLegacyUninstaller != ""
    Delete "$SpectrettaLegacyUninstaller"
    Delete "$INSTDIR\AI桌宠.exe"
    Delete "$INSTDIR\AI 桌宠.exe"
    Delete "$INSTDIR\ToolPerch.exe"
  ${EndIf}
  ${If} $AipetDisableHandoff == 1
    ReadEnvStr $R2 APPDATA
    CreateDirectory "$R2\AI 桌宠"
    FileOpen $0 "$R2\AI 桌宠\install-features.txt" w
    FileWrite $0 "handoff=0"
    FileClose $0
  ${EndIf}
!macroend
!else
!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro runShortcutHelper Uninstall
  ${EndIf}
!macroend
!endif
