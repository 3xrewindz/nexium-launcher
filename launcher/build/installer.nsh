; Nexium installer hooks.
;
; The normal shortcuts point at the bootstrapper mode. It checks the signed
; release feed before the main window opens, downloads and verifies an update
; when needed, and then starts the ordinary launcher (without --updater) so the
; updater cannot loop back into itself.

!macro customInstall
  CreateShortCut "$DESKTOP\Nexium.lnk" "$INSTDIR\Nexium.exe" "--updater" "$INSTDIR\Nexium.exe" 0
  CreateShortCut "$SMPROGRAMS\Nexium.lnk" "$INSTDIR\Nexium.exe" "--updater" "$INSTDIR\Nexium.exe" 0
!macroend
