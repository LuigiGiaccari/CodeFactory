' Windows PowerShell needs a console host. Start it hidden, independently of the Desktop process.
Option Explicit
Dim shell, filesystem, directory, command
Set shell = CreateObject("WScript.Shell")
Set filesystem = CreateObject("Scripting.FileSystemObject")
directory = filesystem.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = filesystem.GetParentFolderName(directory)
command = """%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoLogo -NoProfile -NonInteractive -File """ & filesystem.GetFileName(directory) & "\apply-update.ps1"""
WScript.Quit shell.Run(command, 0, True)
