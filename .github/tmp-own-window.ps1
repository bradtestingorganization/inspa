# Temporary, never for main: opens the project in Inspa's own window with the mouse, and takes a picture.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);'
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size); $bmp.Save("$(Get-Location)\pics\$name.png")
}
$h = (Get-Process Inspa | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1).MainWindowHandle
[void][W.U]::ShowWindow($h, 3); [void][W.U]::SetForegroundWindow($h); Start-Sleep 3
$win = [System.Windows.Automation.AutomationElement]::FromHandle($h)
[void]$win.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition); Start-Sleep 5
Shot "w1-own-window"
$all = $win.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition)
$all | Where-Object { $_.Current.Name } | ForEach-Object { "$($_.Current.ControlType.ProgrammaticName) $($_.Current.Name)" } | Select-Object -First 50
function Press($name) {
  $el = $win.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.Name -eq $name -and $_.Current.ControlType.ProgrammaticName -match 'Button|Edit' } | Select-Object -Last 1
  if (-not $el) { "no $name"; return }
  $r = $el.Current.BoundingRectangle; "clicking $name at $r"
  [void][W.U]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)); Start-Sleep 1
  [W.U]::mouse_event(2, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 80; [W.U]::mouse_event(4, 0, 0, 0, [IntPtr]::Zero)
}
Press "Open a project"; Start-Sleep 3
Press "Its folder"; Start-Sleep 1
[System.Windows.Forms.SendKeys]::SendWait('C:\work\shadcn-admin'); Start-Sleep 1; Shot "w2-typed"
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Start-Sleep 60; Shot "w3-opened"; Start-Sleep 30; Shot "w4-later"
