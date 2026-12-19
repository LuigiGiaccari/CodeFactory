param([Parameter(Mandatory)][string]$WindowTitle,[Parameter(Mandatory)][int]$ExtensionPid,
      [ValidateSet('Report','Approve','Deny','DenyCommand','Repair','ResumeRepair','Conversation','DeclineEdit','AcceptEdit')][string]$Phase='Report',
      [string]$RepairPrompt)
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
function Send-Prompt([string]$PromptText) {
    Fill-Edit 'Message' $PromptText
    Click-Button 'Send'
}
function Wait-Completion {
    for($i=0;$i -lt 50;$i++) {
        $report=Find-Element $window $desc 'Report conversation' $type::Button
        if($report.Current.IsEnabled){return}
        Start-Sleep -Milliseconds 200
    }
    throw 'The packaged chat did not finish its request.'
}
if ($Phase -eq 'Conversation') {
    . (Join-Path $PSScriptRoot 'conversation-ui.ps1')
    return
}
if ($Phase -in 'DeclineEdit','AcceptEdit') {
    $fixture = Get-Content -Raw -LiteralPath (Join-Path $qaRoot 'catalog-input.json') | ConvertFrom-Json
    Click-Button 'New conversation'
    if ($Phase -eq 'DeclineEdit') {
        Click-Button 'Instructions'
        Fill-Edit 'Workspace path' $fixture.path
        Click-Button 'Show sources'
        $null = Find-Element $window $desc 'Close instructions' $type::Button
        Click-Button 'Close instructions'
    }
    Send-Prompt $fixture.prompt
    $null = Find-Element $window $desc 'View full proposal' $type::Button
    if ($Phase -eq 'DeclineEdit') {
        Click-Button 'View full proposal'
        Click-Button 'View changes'
        $null = Find-Element $window $desc 'View full proposal' $type::Button
    }
    if ($Phase -eq 'AcceptEdit') { Click-Button 'Apply' } else { Click-Button 'Cancel' }
    Wait-Completion
    return
}
if ($Phase -in 'Approve','Deny') {
    Send-Prompt 'propose an edit'
    $null=Find-Element $window $desc 'Apply' $type::Button
    if ($Phase -eq 'Approve') { Click-Button 'Apply' } else { Click-Button 'Cancel' }
    Wait-Completion
    return
}
if ($Phase -in 'DenyCommand','Repair') {
    Send-Prompt $RepairPrompt
    $null=Find-Element $window $desc 'Run command' $type::Button
    if ($Phase -eq 'DenyCommand') {
        Click-Button 'Cancel'
    } else {
        Click-Button 'Run command'
        Click-Button 'Apply'
        Click-Button 'Run command'
    }
    Wait-Completion
    return
}
if ($Phase -eq 'ResumeRepair') {
    # Select by title inside the isolated editor, independent of global keyboard focus.
    $combo = Find-Element $window $desc 'Saved conversations' $type::ComboBox
    $combo.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    $item = Find-Element $window $desc $RepairPrompt $type::ListItem
    $item.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
} else {
    Send-Prompt 'hello'
}
Click-Button 'Report conversation'
Fill-Edit 'Describe the problem' 'Review this answer.'
$checkbox = Find-Element $window $desc 'Include conversation text in the report' $type::CheckBox
if($checkbox.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){throw 'Expected transcript to be unchecked.'}
Click-Button 'Save local report'
Click-Button 'Preview GitHub issue'
$null = Find-Element $window $desc 'Create GitHub issue' $type::Button
Click-Button 'Cancel'
