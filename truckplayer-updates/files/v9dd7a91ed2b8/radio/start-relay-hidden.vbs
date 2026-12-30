Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("Wscript.Shell").Run "cmd /c cd /d """ & dir & """ && (if exist bin\node.exe (bin\node.exe relay.js --tunnel) else (node relay.js --tunnel))", 0, False
