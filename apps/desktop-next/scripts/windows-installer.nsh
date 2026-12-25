; The packaged client owns this per-user scheme from install to uninstall.
; Quote the URL and stop switch parsing before the browser-supplied argument.
!macro customInstall
  WriteRegStr HKCU "Software\Classes\linksense-desktop" "" "URL:LinkSense Desktop"
  WriteRegStr HKCU "Software\Classes\linksense-desktop" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\linksense-desktop\DefaultIcon" "" '"$appExe",0'
  WriteRegStr HKCU "Software\Classes\linksense-desktop\shell\open\command" "" '"$appExe" -- "%1"'
!macroend

!macro customUnInstall
  ReadRegStr $0 HKCU "Software\Classes\linksense-desktop\shell\open\command" ""
  ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" -- "%1"'
    DeleteRegKey HKCU "Software\Classes\linksense-desktop"
  ${endif}
!macroend
