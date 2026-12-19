param([Parameter(Mandatory)][string]$WindowTitle,[Parameter(Mandatory)][int]$ExtensionPid,
      [ValidateSet('Report','Approve','Deny','DenyCommand','Repair','ResumeRepair','PlanAndCompact','MemoryAndImport','TaskWorktree','DeclineEdit','AcceptEdit')][string]$Phase='Report',
      [string]$RepairPrompt)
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
function Fill-Edit([string]$Name,[string]$Value) {
    $edit = Find-Element $window $desc $Name $type::Edit
    $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Value)
}
function Select-Option([string]$Name,[string]$Value) {
    $comboCondition = Element-Condition $Name $type::ComboBox
    $itemCondition = Element-Condition $Value $type::ListItem
    $expandPattern = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
    $selectionPattern = [System.Windows.Automation.SelectionPattern]::Pattern
    $itemPattern = [System.Windows.Automation.SelectionItemPattern]::Pattern
    $valuePattern = [System.Windows.Automation.ValuePattern]::Pattern
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $lastAction = -1000
    $requested = $false
    $detail = 'selector missing'
    while ($timer.ElapsedMilliseconds -lt 16000) {
        Start-Sleep -Milliseconds 150
        try {
            # Chromium can replace the select, its popup and its options between
            # any two UIA calls as conversations load. Reacquire on every poll.
            $combo = $window.FindFirst($desc,$comboCondition)
            if (!$combo -or !$combo.Current.IsEnabled) { $detail='selector unavailable'; continue }
            $expand = $combo.GetCurrentPattern($expandPattern)
            $state = $expand.Current.ExpandCollapseState
            $current = @()
            $pattern = $null
            if ($combo.TryGetCurrentPattern($selectionPattern,[ref]$pattern)) {
                $current += @($pattern.GetCurrentSelection() | ForEach-Object { $_.Current.Name })
            }
            if ($combo.TryGetCurrentPattern($valuePattern,[ref]$pattern)) {
                $current += @($pattern.Current.Value)
            }
            $current = @($current | Where-Object { $_ })
            $detail = "$state, selected '$($current -join ', ')'"
            if ($state -eq 'Collapsed' -and ($current -contains $Value -or ($requested -and !$current.Count))) { return }
            # Expand/Select may return before the native menu transition finishes.
            if ($timer.ElapsedMilliseconds-$lastAction -lt 750) { continue }
            if ($state -eq 'Collapsed') {
                $lastAction = $timer.ElapsedMilliseconds
                $expand.Expand()
                continue
            }
            if ($state -ne 'Expanded') { continue }
            if ($current -contains $Value) {
                $lastAction = $timer.ElapsedMilliseconds
                $expand.Collapse()
                continue
            }
            $item = $combo.FindFirst($desc,$itemCondition)
            if (!$item) {
                # The native popup may be a sibling of the webview select.
                $item = $window.FindAll($desc,$itemCondition) | Where-Object { !$_.Current.IsOffscreen } | Select-Object -First 1
            }
            if (!$item -or $item.Current.Name -cne $Value -or !$item.Current.IsEnabled) { continue }
            $choice = $item.GetCurrentPattern($itemPattern)
            $lastAction = $timer.ElapsedMilliseconds
            if ($choice.Current.IsSelected) { $expand.Collapse() } else { $choice.Select() }
            $requested = $true
        } catch {
            $cause = $_.Exception.GetBaseException()
            if ($cause -isnot [System.InvalidOperationException] -and
                $cause -isnot [System.Windows.Automation.ElementNotAvailableException] -and
                $cause -isnot [System.Runtime.InteropServices.COMException]) {
                throw "[$Phase] Selecting '$Value' in '$Name' failed: $($cause.Message)"
            }
            $detail = $cause.Message
        }
    }
    throw "[$Phase] Could not select '$Value' in '$Name' ($detail)."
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
    throw "[$Phase] The packaged chat did not finish its request."
}
if ($Phase -in 'PlanAndCompact','MemoryAndImport','TaskWorktree') {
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
    Select-Option 'Saved conversations' $RepairPrompt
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
