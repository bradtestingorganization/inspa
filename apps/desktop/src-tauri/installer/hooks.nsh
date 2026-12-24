; Steps Tauri's Windows installer runs at its own points (bundle.windows.nsis.installerHooks).

; Windows saves a program's icon by its path, so after an update the desktop, Start menu and taskbar keep drawing the
; old version's icon. SHCNE_ASSOCCHANGED with SHCNF_FLUSH makes the shell drop those icons and read them again.
!macro NSIS_HOOK_POSTINSTALL
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
!macroend
