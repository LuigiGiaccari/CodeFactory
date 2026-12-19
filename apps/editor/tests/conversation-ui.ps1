# Loaded by the existing isolated-window UI driver.
$f = Get-Content -Raw -LiteralPath (Join-Path $qaRoot 'workflow-input.json') | ConvertFrom-Json
function Wait-For([scriptblock]$Probe,[string]$Description) {
    for ($i=0; $i -lt 100; $i++) {
        if (& $Probe) {return}
        Start-Sleep -Milliseconds 150
    }
    throw "[$Phase] Timed out waiting for $Description"
}
function Read-Records {
    $store = Join-Path $env:CODEFACTORY_HOME 'sessions'
    Get-ChildItem -LiteralPath $store -Recurse -Filter '*.json' -File | ForEach-Object {
        # The engine saves by renaming over its journal. A test observer must
        # allow that rename on Windows, even while the old file is still open.
        try {
            $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
            $stream = [IO.File]::Open($_.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,$share)
            $reader = [IO.StreamReader]::new($stream)
            try { $json = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $json | ConvertFrom-Json -ErrorAction Stop
        } catch [IO.FileNotFoundException] {
            # A journal was moved between enumeration and opening.
        }
    }
}
function Task-Session { Read-Records | Where-Object title -eq $f.prompts.ask | Select-Object -First 1 }
function Set-SavedMode([string]$Label) {
    # A UIA selection can arrive before Chromium dismisses its previous combo
    # popup. Verify the persisted choice before sending the next message.
    for ($attempt=0;$attempt -lt 3;$attempt++) {
        Wait-For { (Find-Element $window $desc 'Conversation mode' $type::ComboBox).Current.IsEnabled } 'enabled mode selector'
        Select-Option 'Conversation mode' $Label
        for ($i=0;$i -lt 10;$i++) {
            if ((Task-Session).mode -eq $Label.ToLowerInvariant()) { return }
            Start-Sleep -Milliseconds 200
        }
    }
    throw "The selected $Label mode was not saved."
}
function Wait-Reply([string]$Expected) {
    Wait-For { @(Read-Records | Where-Object { $_.messages[-1].content -eq $Expected -and $_.outcome -eq 'complete' }).Count } "reply: $Expected"
    Wait-Completion
}
function Select-File([string]$File) {
    Click-Button 'Import conversation'
    $class = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ClassNameProperty,'#32770')
    $picker = $null
    for ($i=0;$i -lt 60 -and !$picker;$i++) {
        $dialogs = $root.FindAll([System.Windows.Automation.TreeScope]::Children,$class)
        foreach ($candidate in $dialogs) {
            if ($candidate.Current.ProcessId -in $qaPids) { $picker = $candidate; break }
        }
        if (!$picker) { $picker = $window.FindFirst($desc,$class) }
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

$target = Join-Path $f.workspace 'workflow.txt'
if ($Phase -eq 'PlanAndCompact') {
    Click-Button 'New conversation'
    Select-Option 'Conversation mode' 'Ask'
    Send-Prompt $f.prompts.ask
    Wait-Reply 'Tool failed: Ask mode is read-only.'
    Set-SavedMode 'Plan'
    Send-Prompt $f.prompts.plan
    Click-Button 'Apply'
    Wait-Reply 'Wrote PLAN.md'
    Click-Button 'View plan'
    Click-Button 'Close saved plan'
    Set-SavedMode 'Act'
    if (Test-Path -LiteralPath $target) {throw 'The plan wrote into the primary workspace before it was executed.'}
    Click-Button 'Execute plan'
    Click-Button 'Apply'
    Wait-Reply 'Wrote workflow.txt'
    $beforeCompact = (Task-Session).compaction.count
    Click-Button 'Compact context'
    try {
        Wait-For { (Task-Session).compaction.count -eq $beforeCompact+1 } 'one compacted context saved after clicking Compact context'
    } catch {
        $record = Task-Session
        $id = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,'status')
        $status = $window.FindFirst($desc,$id)
        $notice = if ($status) {
            $content = $status.FindAll($desc,[System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }
            ((@($status.Current.Name)+@($content)) -join ' ').Trim()
        } else { 'unavailable' }
        throw "[$Phase] Compact context: session $($record.sessionId), before $beforeCompact, after $($record.compaction.count), outcome $($record.outcome), notice '$notice'."
    }
    return
}

if ($Phase -eq 'MemoryAndImport') {
    Click-Button 'Memory'
    Select-Option 'Memory scope' 'Personal'
    Fill-Edit 'Note' $f.userNote
    Click-Button 'Save note'
    Wait-For {
        $input = Find-Element $window $desc 'Note' $type::Edit
        $input.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -eq ''
    } 'saved personal note'
    Select-Option 'Memory scope' 'Workspace'
    Fill-Edit 'Note' $f.workspaceNote
    Click-Button 'Save note'
    Wait-For {
        $input = Find-Element $window $desc 'Note' $type::Edit
        $input.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -eq ''
    } 'saved workspace note'
    Click-Button 'Close memory'
    Click-Button 'New conversation'
    Send-Prompt $f.prompts.remember
    Wait-Reply ($f.userNote + ' ' + $f.workspaceNote)
    Select-File $f.transcript
    Wait-For { @(Read-Records | Where-Object { $_.messages[-1].content -eq 'Previously chose amber.' }).Count } 'imported transcript'
    Send-Prompt $f.prompts.continue
    Wait-Reply 'Amber confirmed.'
    return
}

# Commit the fixture before branching, so the isolated task starts from a known HEAD.
[Environment]::SetEnvironmentVariable('GIT_CONFIG_COUNT',$null,'Process')
[IO.File]::WriteAllText($target,'task baseline')
& git -C $f.workspace config core.autocrlf false
& git -C $f.workspace -c user.name=Tester -c user.email=tester@example.invalid add -- 'workflow.txt'
if ($LASTEXITCODE -ne 0) {throw 'Could not stage the fixture'}
& git -C $f.workspace -c user.name=Tester -c user.email=tester@example.invalid commit -qm 'Fixture baseline'
if ($LASTEXITCODE -ne 0) {throw 'Could not save the fixture baseline'}
Click-Button 'Worktrees'
Fill-Edit 'Worktree title' 'Workflow isolation'
Click-Button 'Create worktree'
$registry = Join-Path $env:CODEFACTORY_HOME 'task-worktrees'
Wait-For { (Test-Path -LiteralPath $registry) -and @(Get-ChildItem -LiteralPath $registry -Filter '*.json').Count } 'task checkout'
$managed = Get-Content -Raw -LiteralPath (Get-ChildItem -LiteralPath $registry -Filter '*.json')[0].FullName | ConvertFrom-Json
Wait-For { (Find-Element $window $desc 'Apply changes' $type::Button).Current.IsEnabled } 'active worktree'
Click-Button 'Close worktrees'
Send-Prompt $f.prompts.write
Click-Button 'Apply'
Wait-For { @(Read-Records | Where-Object { $_.title -eq $f.prompts.write -and $_.outcome -eq 'complete' }).Count } 'task write'
if ((Get-Content -Raw -LiteralPath $target) -ne 'task baseline') {throw 'The primary checkout changed unexpectedly.'}
$taskFile = Join-Path $managed.workspace 'workflow.txt'
if ((Get-Content -Raw -LiteralPath $taskFile) -ne $f.contents) {throw 'The managed checkout is missing the approved edit.'}
# Make an additional independent untracked change to exercise staged application.
[IO.File]::WriteAllText((Join-Path $managed.workspace 'task-only.txt'),'task work')
Click-Button 'Worktrees'
Click-Button 'Apply changes'
Click-Button 'Confirm'
Wait-For { Test-Path -LiteralPath (Join-Path $f.workspace 'task-only.txt') } 'applied task changes'
Click-Button 'Use primary workspace'
Click-Button 'Close worktrees'
