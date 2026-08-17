Set WshShell = CreateObject("WScript.Shell")
WshShell.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\backend"
WshShell.Run "node server.js", 0, False
WScript.Sleep 2000
WshShell.Run "http://localhost:4000"
