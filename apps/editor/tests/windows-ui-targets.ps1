function Get-UniqueNativeWindow($Candidates,[string]$Ambiguous) {
    $selected = $null
    $handle = 0
    foreach ($candidate in $Candidates) {
        $current = $candidate.Current.NativeWindowHandle
        if (!$current) { throw 'A matching UI Automation window has no native handle.' }
        # UI Automation can enumerate the same window twice during a transition.
        if ($selected -and $current -ne $handle) { throw $Ambiguous }
        if (!$selected) { $selected = $candidate; $handle = $current }
    }
    return $selected
}

function Get-OwnedNativePicker($Candidates,[IntPtr]$Workbench,[string]$Ambiguous) {
    if (!('CodeFactory.QaWindowOwner' -as [type])) {
        Add-Type -Namespace CodeFactory -Name QaWindowOwner -MemberDefinition @'
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        public static extern System.IntPtr GetAncestor(System.IntPtr window, int flags);
'@
    }
    $owned = foreach ($candidate in $Candidates) {
        $handle = [IntPtr]$candidate.Current.NativeWindowHandle
        # GA_ROOTOWNER follows native parent/owner links through nested dialogs.
        if ($handle -ne [IntPtr]::Zero -and [CodeFactory.QaWindowOwner]::GetAncestor($handle,3) -eq $Workbench) {
            $candidate
        }
    }
    return Get-UniqueNativeWindow $owned $Ambiguous
}
