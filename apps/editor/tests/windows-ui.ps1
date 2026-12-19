param([Parameter(Mandatory)][string]$WindowTitle)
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
$window = Find-Element $root ([System.Windows.Automation.TreeScope]::Children) $WindowTitle $type::Window
function Click-Button([string]$Name) {
    $button = Find-Element $window $desc $Name $type::Button
    $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Fill-Edit([string]$Name,[string]$Value) {
    $edit = Find-Element $window $desc $Name $type::Edit
    $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Value)
}
Fill-Edit 'Message' 'hello'
Click-Button 'Send'
$null = Find-Element $window $desc 'editor result' $type::Text
Click-Button 'Report conversation'
Fill-Edit 'Describe the problem' 'Review this answer.'
$checkbox = Find-Element $window $desc 'Include conversation text in the report' $type::CheckBox
if($checkbox.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState -ne [System.Windows.Automation.ToggleState]::Off){throw 'Expected transcript to be unchecked.'}
Click-Button 'Save local report'
Click-Button 'Preview GitHub issue'
$null = Find-Element $window $desc 'Create GitHub issue' $type::Button
Click-Button 'Cancel'
