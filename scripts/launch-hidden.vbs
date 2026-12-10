Option Explicit

Dim fso, shell, scriptDir, rootDir, daemonScript, nodeExe, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
rootDir = fso.GetParentFolderName(scriptDir)
daemonScript = fso.BuildPath(fso.BuildPath(rootDir, "src"), "daemon.mjs")

If Not fso.FileExists(daemonScript) Then
  MsgBox "agy-learn daemon script not found:" & vbCrLf & daemonScript, vbCritical, "agy-learn"
  WScript.Quit 1
End If

Function ResolveNodeExe(fsoObj, shellObj)
  Dim candidates, i, p
  candidates = Array( _
    shellObj.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
    shellObj.ExpandEnvironmentStrings("%ProgramFiles(x86)%\nodejs\node.exe"), _
    shellObj.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\node.exe") _
  )
  For i = 0 To UBound(candidates)
    p = candidates(i)
    If Len(p) > 0 And fsoObj.FileExists(p) Then
      ResolveNodeExe = p
      Exit Function
    End If
  Next
  ResolveNodeExe = "node.exe"
End Function

nodeExe = ResolveNodeExe(fso, shell)
shell.CurrentDirectory = rootDir
cmd = """" & nodeExe & """ """ & daemonScript & """"

' Window style 0 = completely hidden (zero black console window flash), False = do not block.
shell.Run cmd, 0, False
