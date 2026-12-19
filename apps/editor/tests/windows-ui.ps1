param([Parameter(Mandatory)][string]$WindowTitle,[Parameter(Mandatory)][int]$ExtensionPid,
      [ValidateSet('Report','Approve','Deny')][string]$Phase='Report')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = [System.Windows.Automation.AutomationElement]::RootElement
function Find-Element($Parent,$Scope,[string]$Label,$Type) {
    $labelCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$Label)
    $typeCondition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$Type)
    $condition = [System.Windows.Automation.AndCondition]::new($labelCondition,$typeCondition)
    for ($i=0;$i -lt 50;$i++) {
        $element = $Parent.FindFirst($Scope,$condition)
        if ($element) {return $element}
        Start-Sleep -Milliseconds 200
    }
    throw "Control missing: $Label"
}
$desc = [System.Windows.Automation.TreeScope]::Descendants
$type = [System.Windows.Automation.ControlType]
$qaRoot = [IO.Path]::GetDirectoryName($env:CODEFACTORY_QA_RECEIPT)
$qaPids = @()
$ancestor = Get-CimInstance Win32_Process -Filter "ProcessId=$ExtensionPid"
while ($ancestor -and $ancestor.Name -match '^Code\.exe$') {
    if ($ancestor.CommandLine -and $ancestor.CommandLine.Contains($qaRoot)) { $qaPids += [int]$ancestor.ProcessId }
    $ancestor = Get-CimInstance Win32_Process -Filter "ProcessId=$($ancestor.ParentProcessId)"
}
$window = $null
for($iteration=0;$iteration -lt 40 -and !$window;$iteration++) {
    foreach($processId in $qaPids) {
        $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$processId)
        $walls = $root.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
        foreach($candidate in $walls) {
            if($candidate.Current.ControlType -eq $type::Window) { $window=$candidate; break }
        }
        if($window){ break }
    }
    if(!$window){Start-Sleep -Milliseconds 200}
}
if(!$window){$window=Find-Element $root ([System.Windows.Automation.TreeScope]::Children) $WindowTitle $type::Window}
$window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal)
function Click-Button([string]$Name) {
    $button = Find-Element $window $desc $Name $type::Button
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Fill-Edit([string]$Name,[string]$Value) {
    $edit = Find-Element $window $desc $Name $type::Edit
    $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Value)
}
if($Phase -ne 'Report') {
    Fill-Edit 'Message' 'propose an edit'
    Click-Button 'Send'
    $apply=Find-Element $window $desc 'Apply' $type::Button
    if($Phase -eq 'Approve'){
        $apply.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    }else{
        Click-Button 'Cancel'
    }
    # This button becomes enabled only after the tool result and final response.
    for($i=0;$i -lt 50;$i++) {
        $report=Find-Element $window $desc 'Report conversation' $type::Button
        if($report.Current.IsEnabled){return}
        Start-Sleep -Milliseconds 200
    }
    throw 'The packaged chat did not finish its edit request.'
}
Fill-Edit 'Message' 'hello'
Click-Button 'Send'
Click-Button 'Report conversation'
Fill-Edit 'Describe the problem' 'Review this answer.'
$checkbox = Find-Element $window $desc 'Include conversation text in the report' $type::CheckBox
if($checkbox.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){throw 'Expected transcript to be unchecked.'}
Click-Button 'Save local report'
Click-Button 'Preview GitHub issue'
$null = Find-Element $window $desc 'Create GitHub issue' $type::Button
Click-Button 'Cancel'
