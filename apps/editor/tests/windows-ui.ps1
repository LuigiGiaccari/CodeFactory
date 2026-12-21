param([Parameter(Mandatory)][string]$Phase,[Parameter(Mandatory)][int]$EditorPid,
      [Parameter(Mandatory)][ValidateSet('ApproveEdit','DeclineEdit','ApproveCommand','DeclineCommand','Repair','Confirm','RejectPatch','AcceptPatch','SelectFile')][string]$Action,
      [string]$FilePath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
function Element-Condition([string]$Label,$Type) {
    $labelCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$Label)
    $typeCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$Type)
    return [System.Windows.Automation.AndCondition]::new($labelCondition,$typeCondition)
}
function Find-Element($Parent,$Scope,[string]$Label,$Type) {
    $condition = Element-Condition $Label $Type
    for ($i=0;$i -lt 50;$i++) {
        $element = $Parent.FindFirst($Scope,$condition)
        if ($element) {return $element}
        Start-Sleep -Milliseconds 200
    }
    throw "[$Phase] Control missing: $Label"
}
$desc = [System.Windows.Automation.TreeScope]::Descendants
$type = [System.Windows.Automation.ControlType]
if (!$env:CODEFACTORY_QA_TITLE) { throw "[$Phase] Missing the isolated editor window title." }
$processCondition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ProcessIdProperty,$EditorPid)
$window = $null
for ($iteration=0; $iteration -lt 40 -and !$window; $iteration++) {
    $candidates = $root.FindAll([System.Windows.Automation.TreeScope]::Children,$processCondition)
    foreach ($candidate in $candidates) {
        if ($candidate.Current.ControlType -eq $type::Window -and
            $candidate.Current.Name.EndsWith($env:CODEFACTORY_QA_TITLE,[StringComparison]::Ordinal)) {
            if ($window) { throw "[$Phase] Multiple editor windows match this run's title." }
            $window = $candidate
        }
    }
    if (!$window) { Start-Sleep -Milliseconds 200 }
}
if (!$window) { throw "[$Phase] Could not locate this run's editor window in process $EditorPid." }
function Click-Button([string]$Name) {
    $condition = Element-Condition $Name $type::Button
    for ($i=0; $i -lt 100; $i++) {
        try {
            $button = $window.FindFirst($desc,$condition)
            if ($button -and $button.Current.IsEnabled) {
                $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                return
            }
        } catch {
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [System.Windows.Automation.ElementNotAvailableException] -and
                $cause -isnot [System.Windows.Automation.ElementNotEnabledException]) {
                throw "[$Phase] Could not invoke '$Name': $($cause.Message)"
            }
        }
        Start-Sleep -Milliseconds 150
    }
    throw "[$Phase] Button '$Name' did not become available."
}
function Select-File([string]$File) {
    $class = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty,'#32770')
    $picker = $null
    for ($i=0;$i -lt 60 -and !$picker;$i++) {
        $picker = $window.FindFirst($desc,$class)
        if (!$picker) {
            $condition = [System.Windows.Automation.AndCondition]::new($class,$processCondition)
            $dialogs = $root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
            if ($dialogs.Count -gt 1) { throw "[$Phase] Multiple native file pickers in the isolated editor." }
            if ($dialogs.Count -eq 1) { $picker = $dialogs[0] }
        }
        if (!$picker) { Start-Sleep -Milliseconds 150 }
    }
    if (!$picker) { throw 'No file picker opened in the isolated editor.' }
    $auto = [System.Windows.Automation.AutomationElement]::AutomationIdProperty
    $nameBox = [System.Windows.Automation.PropertyCondition]::new($auto,'1148')
    $box = $picker.FindFirst($desc,$nameBox)
    if (!$box) {throw 'The native file-name box is missing.'}
    $editType = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$type::Edit)
    $edit = $box.FindFirst($desc,$editType)
    if (!$edit) { $edit = $box }
    # The Win32 common dialog exposes the filename combo through different UIA
    # patterns across Windows releases. Its edit control accepts text directly.
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FilePickerControls {
    private delegate bool Visitor(IntPtr widget, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Visitor visitor, IntPtr context);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr win, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr win, int msg, IntPtr wp, string text);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr win, int msg, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
    public static void Choose(IntPtr dialog, IntPtr filename, string path) {
        if(dialog==IntPtr.Zero || filename==IntPtr.Zero || !IsChild(dialog,filename))
            throw new Exception("The filename control does not belong to the isolated dialog.");
        IntPtr edit=IntPtr.Zero;
        Visitor inspect=(win,arg)=>{
            var name=new StringBuilder(128);
            GetClassName(win,name,name.Capacity);
            if(name.ToString()!="Edit") return true;
            edit=win;
            return false;
        };
        if(inspect(filename,IntPtr.Zero)) EnumChildWindows(filename,inspect,IntPtr.Zero);
        if(edit==IntPtr.Zero) throw new Exception("No editable filename control.");
        if(SendMessage(edit,12,IntPtr.Zero,path)==IntPtr.Zero) throw new Exception("Could not fill the filename.");
        if(!PostMessage(dialog,273,new IntPtr(1),IntPtr.Zero)) throw new Exception("Could not submit the file picker.");
    }
}
'@
    $hwnd=[IntPtr]$box.Current.NativeWindowHandle
    if (!$hwnd.ToInt64()) { $hwnd=[IntPtr]$edit.Current.NativeWindowHandle }
    [FilePickerControls]::Choose([IntPtr]$picker.Current.NativeWindowHandle,$hwnd,$File)
}


# All controls below belong to VS Code's confirmation UI or its OS file picker.
# Chat controls are operated in the installed webview by the Playwright driver.
switch ($Action) {
    'SelectFile' { Select-File $FilePath }
    'ApproveEdit' { Click-Button 'Apply' }
    'ApproveCommand' { Click-Button 'Run command' }
    'DeclineEdit' { $null=Find-Element $window $desc 'Apply' $type::Button; Click-Button 'Cancel' }
    'DeclineCommand' { $null=Find-Element $window $desc 'Run command' $type::Button; Click-Button 'Cancel' }
    'Repair' { Click-Button 'Run command'; Click-Button 'Apply'; Click-Button 'Run command' }
    'Confirm' { Click-Button 'Confirm' }
    'RejectPatch' {
        Click-Button 'View full proposal'
        Click-Button 'View changes'
        $null=Find-Element $window $desc 'View full proposal' $type::Button
        Click-Button 'Cancel'
    }
    'AcceptPatch' { $null=Find-Element $window $desc 'View full proposal' $type::Button; Click-Button 'Apply' }
}
