' Finance Agent v2.0 - Launcher
' Double-click to start

Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

currentDir = fso.GetParentFolderName(WScript.ScriptFullName)
batPath = currentDir & "\start.bat"

If fso.FileExists(batPath) Then
    WshShell.Run "cmd /c cd /d """ & currentDir & """ && """ & batPath & """", 1, False
End If
