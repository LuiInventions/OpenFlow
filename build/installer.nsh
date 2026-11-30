!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    !ifdef APP_PACKAGE_URL
      !ifndef OPENFLOW_DOWNLOAD_OVERRIDE
        !define OPENFLOW_DOWNLOAD_OVERRIDE
        !macroundef downloadApplicationFiles
        !include "${BUILD_RESOURCES_DIR}\nsis\webPackage.nsh"
      !endif
    !endif
  !endif
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File /oname=OpenFlow-stop.ps1 "${BUILD_RESOURCES_DIR}\stop-openflow.ps1"
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\OpenFlow-stop.ps1" -InstallDirectory "$INSTDIR"`
  Pop $R0
  SetOutPath "$INSTDIR"
  Sleep 300
!macroend

# No finish page: its full-window layout looked like the installer starting over
# and required another click before OpenFlow opened. Instead the installer closes
# itself after a successful install and opens OpenFlow directly.
!macro customFinishPage
!macroend

!macro customInstall
  # On every install, including silent updates and same-version reinstalls.
  ClearErrors
  FileOpen $R1 "$INSTDIR\openflow-installation" w
  ${IfNot} ${Errors}
    FileWrite $R1 "${VERSION}"
    FileClose $R1
  ${EndIf}
  ClearErrors
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "OpenFlow" '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\"'
  # Retire the temporary local Inno installer only after this NSIS update succeeds.
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.openflow.desk_is1" "InstallLocation"
  ${If} $R0 == "$INSTDIR"
  ${OrIf} $R0 == "$INSTDIR\"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\local.openflow.desk_is1"
    Delete "$INSTDIR\unins000.exe"
    Delete "$INSTDIR\unins000.dat"
    Delete "$INSTDIR\unins000.msg"
  ${EndIf}
  ${IfNot} ${Silent}
    SetAutoClose true
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--installed"
  ${EndIf}
!macroend

!macro customUnInstall
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "OpenFlow"
  ${If} $R0 == '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\"'
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "OpenFlow"
  ${EndIf}
!macroend
