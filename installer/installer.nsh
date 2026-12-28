; zip で配っていたころの本体を片付ける（設定は残す）。exe を消せない＝起動中なら何もしない
!macro removeOldCopy DIR EXE
  ${if} ${FileExists} "$LOCALAPPDATA\Programs\${DIR}\${EXE}"
    ClearErrors
    Delete "$LOCALAPPDATA\Programs\${DIR}\${EXE}"
    ${ifNot} ${Errors}
      RMDir /r "$LOCALAPPDATA\Programs\${DIR}"
    ${endIf}
  ${endIf}
!macroend

!macro customInstall
  !insertmacro removeOldCopy "AgentToban" "AgentToban.exe"
  !insertmacro removeOldCopy "AgentDeck" "AgentDeck.exe"
  Delete "$DESKTOP\Agent Deck.lnk"
  Delete "$SMPROGRAMS\Agent Deck.lnk"
!macroend
