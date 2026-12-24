# Temporary, never for main: clicks through the Inspa installer's pages as a person would, taking a picture of each.
param([string]$Setup)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);'
$A = [System.Windows.Automation.AutomationElement]
$script:n = 0
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size)
  $script:n++; $bmp.Save(("{0}\pics\{1:d2}-{2}.png" -f (Get-Location), $script:n, $name)); $g.Dispose(); $bmp.Dispose()
}
Shot "before"
Start-Process $Setup
$last = ""; $quiet = 0; $seen = $false; $script:fin = 0
for ($i = 0; $i -lt 150; $i++) {
  Start-Sleep -Seconds 2
  $wins = $A::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition) | Where-Object {
    $p = (Get-Process -Id $_.Current.ProcessId -ErrorAction SilentlyContinue).ProcessName
    $p -match 'setup|uninstall|^Un' -and $_.Current.ClassName -eq '#32770' }
  if (-not $wins) { $quiet++; if ($seen -and $quiet -ge 5) { break }; continue }
  $quiet = 0; $seen = $true
  $all = @($wins | ForEach-Object { $_.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition) })
  $state = (@($all | Where-Object { $_.Current.Name -and -not $_.Current.IsOffscreen } | ForEach-Object {
    $t = $null; $s = ""
    if ($_.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$t)) { $s = "=" + $t.Current.ToggleState }
    if ($_.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$t)) { $s = "=" + $t.Current.IsSelected }
    "[" + $_.Current.Name + $s + "]" }) -join " ")
  if ($state -ne $last) { Write-Output "PAGE: $state"; Shot "page"; $last = $state }
  foreach ($want in 'OK', 'Yes', 'Next >', 'Install', 'Uninstall', 'Finish', 'Close') {
    $b = $all | Where-Object { $_.Current.Name -eq $want -and $_.Current.IsEnabled -and -not $_.Current.IsOffscreen -and $_.Current.ClassName -eq 'Button' } | Select-Object -First 1
    if ($b) {
      $top = [IntPtr]($wins | Select-Object -First 1).Current.NativeWindowHandle
      Write-Output "CLICK: $want (hung: $([W.U]::IsHungAppWindow($top)))"
      if ($want -eq 'Finish') {
        $script:fin++
        if ($script:fin -gt 6) { Write-Output "::error::Finish did not close the installer"; $i = 999; break }
        [void][W.U]::SetForegroundWindow($top); Start-Sleep -Milliseconds 500
        Write-Output "in front: $([W.U]::GetForegroundWindow() -eq $top)"
        $r = $b.Current.BoundingRectangle
        [void][W.U]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)); Start-Sleep -Milliseconds 300
        [W.U]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 100; [W.U]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
        Start-Sleep 3; Shot "finish-clicked"; break
      }
      [void][W.U]::PostMessage([IntPtr]$b.Current.NativeWindowHandle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero); break }
  }
}
if (-not $seen) { Write-Output "::error::the installer never showed a window" }
Start-Sleep -Seconds 40
Shot "after"
(New-Object -ComObject Shell.Application).MinimizeAll(); Start-Sleep -Seconds 4
Shot "desktop"
