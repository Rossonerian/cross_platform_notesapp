; Create and remove the Start Menu Quick Capture shortcut for the NSIS installer.
!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$SMPROGRAMS\Pebble"
  CreateShortcut "$SMPROGRAMS\Pebble\Pebble Quick Capture.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "--capture"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$SMPROGRAMS\Pebble\Pebble Quick Capture.lnk"
!macroend
