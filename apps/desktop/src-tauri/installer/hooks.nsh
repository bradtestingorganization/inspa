; Steps Tauri's Windows installer runs at its own points (bundle.windows.nsis.installerHooks).
;
; Up to 0.2.9 the app was inspa-desktop.exe. It is Inspa.exe now (mainBinaryName in tauri.windows.conf.json) because
; Windows saves a program's icon by its path: updates that kept the path kept the old logo on the desktop. Tauri's
; installer deletes the old file and moves the desktop and Start menu shortcuts by itself; the rest is here.

; Offers to close an old version that is still open, as the installer does for the new name.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro CheckIfAppIsRunning "$INSTDIR\inspa-desktop.exe" "${PRODUCTNAME}"
!macroend

; Moves a taskbar pin, which the installer leaves pointing at the deleted file.
!macro NSIS_HOOK_POSTINSTALL
  !define TASKBAR_PIN "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${PRODUCTNAME}.lnk"
  !insertmacro IsShortcutTarget "${TASKBAR_PIN}" "$INSTDIR\inspa-desktop.exe"
  Pop $0
  ${If} $0 = 1
    !insertmacro SetShortcutTarget "${TASKBAR_PIN}" "$INSTDIR\${MAINBINARYNAME}.exe"
  ${EndIf}
  !undef TASKBAR_PIN
!macroend
