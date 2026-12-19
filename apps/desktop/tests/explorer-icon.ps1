param(
    [Parameter(Mandatory)][string] $Executable,
    [Parameter(Mandatory)][string] $ReferenceIcon
)
$ErrorActionPreference = 'Stop'
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;

public static class ExplorerIcon {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHDefExtractIcon(string file, int index, uint flags,
        out IntPtr largeIcon, IntPtr smallIcon, uint size);
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr icon);

    private static Bitmap Read(string file, int size) {
        IntPtr handle;
        if (SHDefExtractIcon(file, 0, 0, out handle, IntPtr.Zero, (uint)size) != 0 || handle == IntPtr.Zero)
            throw new InvalidOperationException("Windows could not extract a " + size + " px icon from " + file);
        try {
            using (Icon icon = Icon.FromHandle(handle)) {
                return icon.ToBitmap();
            }
        } finally {
            DestroyIcon(handle);
        }
    }

    public static void Compare(string executable, string reference, int size) {
        using (Bitmap actual = Read(executable, size))
        using (Bitmap expected = Read(reference, size)) {
            if (actual.Size != new Size(size, size) || actual.Size != expected.Size)
                throw new InvalidOperationException("Unexpected dimensions for " + size + " px shell icon");
            for (int y = 0; y < size; y++)
                for (int x = 0; x < size; x++)
                    if (actual.GetPixel(x, y).ToArgb() != expected.GetPixel(x, y).ToArgb())
                        throw new InvalidOperationException("The " + size + " px executable icon differs at " + x + "," + y);
        }
    }
}
'@
$executablePath = (Resolve-Path -LiteralPath $Executable).Path
$referencePath = (Resolve-Path -LiteralPath $ReferenceIcon).Path
foreach ($size in 16, 20, 24, 32, 40, 48, 64, 128, 256) {
    [ExplorerIcon]::Compare($executablePath, $referencePath, $size)
}
Write-Output 'Windows shell extracted the Factory C artwork at all nine sizes from the installed executable.'
