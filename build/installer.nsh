; ToolPerch retains the prior installation identity and installs the base only.
!include LogicLib.nsh
!include FileFunc.nsh

; 升级/卸载前先关掉正在运行的旧版本。
; 默认实现按安装目录用 PowerShell + WMI 找进程，机器上 WMI 慢或被策略限制时会长时间没有反馈，
; 杀不掉时还会弹「无法关闭」重试框，安装看起来就卡在「正在关闭旧版本」。
; 这里按可执行文件名直接 taskkill（不碰 WMI），再确认一次；仍杀不掉通常是旧版本以管理员身份启动，
; 直接给出明确提示并退出，避免装到一半留下坏文件。
!macro customCheckAppRunning
  DetailPrint "正在关闭已运行的 ${PRODUCT_NAME}…"
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
  Pop $R0
  Sleep 700
  nsExec::Exec '"$SYSDIR\cmd.exe" /C tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO CSV /NH | "$SYSDIR\findstr.exe" /B /I /C:"\"${APP_EXECUTABLE_FILENAME}\""'
  Pop $R0
  ${If} $R0 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "旧版 ${PRODUCT_NAME} 还在运行（可能以管理员身份启动）。请从托盘菜单退出后重新运行安装。" /SD IDOK
    Quit
  ${EndIf}

  ; 1.2.x 的卸载器会先跑 PowerShell/WMI 查进程，部分机器上这条命令长时间不返回，
  ; 覆盖安装就会一直停在等它的那几个步骤上。目标目录里已经有旧程序时跳过它的卸载器：
  ; 新安装会覆盖同名文件，并重建快捷方式和卸载项。
  !ifndef BUILD_UNINSTALLER
    ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ReadRegStr $R1 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
      ${If} $R1 != ""
        DetailPrint "跳过旧版卸载器（直接覆盖安装）"
        DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}"
        !ifdef UNINSTALL_REGISTRY_KEY_2
          DeleteRegKey SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}"
        !endif
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!ifndef BUILD_UNINSTALLER
Var AipetDisableHandoff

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
  ; Keep supporting the old explicit opt-out. Model credentials are set in the app.
  ${If} $AipetDisableHandoff == 1
    ReadEnvStr $R2 APPDATA
    CreateDirectory "$R2\AI 桌宠"
    FileOpen $0 "$R2\AI 桌宠\install-features.txt" w
    FileWrite $0 "handoff=0"
    FileClose $0
  ${EndIf}
!macroend
!endif
