; Has Explorer open work files (.denkit) with den-kit. electron-builder's own fileAssociations is documented only for
; installers that install for every user. Here it would take the files from an app that has them already, leave the
; path to den-kit without quotes, and not tell Explorer of the change.
!define WORK_FILE_TYPE "${APP_ID}.work"

; An update runs this too, and so adds it to an installed den-kit that does not have it.
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WORK_FILE_TYPE}" "" "den-kit work file"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WORK_FILE_TYPE}\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${WORK_FILE_TYPE}\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.denkit\OpenWithProgids" "${WORK_FILE_TYPE}"
  ReadRegStr $0 HKCR ".denkit" ""
  ReadRegStr $0 HKCR "$0\shell\open\command" ""
  ${if} $0 == ""
    WriteRegStr SHELL_CONTEXT "Software\Classes\.denkit" "" "${WORK_FILE_TYPE}"
  ${endIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; The uninstaller tells Explorer itself, after this. An update runs it too, during which the files stay den-kit's.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey SHELL_CONTEXT "Software\Classes\${WORK_FILE_TYPE}"
    DeleteRegValue SHELL_CONTEXT "Software\Classes\.denkit\OpenWithProgids" "${WORK_FILE_TYPE}"
    ReadRegStr $0 SHELL_CONTEXT "Software\Classes\.denkit" ""
    ${if} $0 == "${WORK_FILE_TYPE}"
      DeleteRegValue SHELL_CONTEXT "Software\Classes\.denkit" ""
    ${endIf}
  ${endIf}
!macroend
