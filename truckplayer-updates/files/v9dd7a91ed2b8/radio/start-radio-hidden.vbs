Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("Wscript.Shell").Run "cmd /c cd /d """ & dir & """ && (if exist bin\node.exe (bin\node.exe truckplayer-radio.js) else (node truckplayer-radio.js))", 0, False
