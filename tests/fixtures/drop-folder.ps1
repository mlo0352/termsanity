param([string]$Folder, [int]$AppProcessId, [int]$ClientX, [int]$ClientY)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or !$env:CI) {
  throw 'Physical file-drop checks require a hosted test machine.'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class FileDropMouse {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int x,y; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Point p);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  public static Point Target(int pid, int x, int y) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h,p) => { uint id; GetWindowThreadProcessId(h,out id); if (id == pid && IsWindowVisible(h)) { found=h; return false; } return true; },IntPtr.Zero);
    var point = new Point { x=x, y=y };
    if (found == IntPtr.Zero || !ClientToScreen(found,ref point)) throw new Exception("Fixture app window not found");
    return point;
  }
  public static void Drag(int x, int y, int targetX, int targetY) {
    new Thread(() => {
      Thread.Sleep(400); SetCursorPos(x,y); mouse_event(2,0,0,0,UIntPtr.Zero); Thread.Sleep(100);
      for (int i=1;i<=30;i++) { SetCursorPos(x+(targetX-x)*i/30,y+(targetY-y)*i/30); Thread.Sleep(20); }
      Thread.Sleep(150); mouse_event(4,0,0,0,UIntPtr.Zero);
    }) { IsBackground=true }.Start();
  }
  public static void ShowFixture(IntPtr h) { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0043); }
}
'@
if (!(Test-Path -LiteralPath $Folder -PathType Container)) { throw 'Missing fixture folder' }
$target = [FileDropMouse]::Target($AppProcessId, $ClientX, $ClientY)
$form = New-Object Windows.Forms.Form
$form.Text = 'TermSanity isolated file-drop fixture'
$form.StartPosition = 'Manual'
$form.Location = New-Object Drawing.Point(30,30)
$form.ClientSize = New-Object Drawing.Size(200,70)
$button = New-Object Windows.Forms.Button
$button.Dock = 'Fill'
$button.Text = 'Fixture folder'
$form.Controls.Add($button)
$button.Add_MouseDown({
  $data = New-Object Windows.Forms.DataObject
  $data.SetData([Windows.Forms.DataFormats]::FileDrop, [string[]]@($Folder))
  $null = $button.DoDragDrop($data, [Windows.Forms.DragDropEffects]::Copy)
  $form.Close()
})
$form.Add_Shown({
  [FileDropMouse]::ShowFixture($form.Handle)
  $point = $button.PointToScreen((New-Object Drawing.Point(40,30)))
  [FileDropMouse]::Drag($point.X, $point.Y, $target.x, $target.y)
})
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 15000
$timer.Add_Tick({ $form.Close() })
$timer.Start()
try { [Windows.Forms.Application]::Run($form) } finally { $timer.Dispose(); $form.Dispose() }
