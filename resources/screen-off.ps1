# Turns the monitor off (the same as Windows' own "turn off the display").
# Any mouse or keyboard input turns it back on.
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class JamScreen {
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
  public static void Off() {
    IntPtr r;
    // HWND_BROADCAST, WM_SYSCOMMAND, SC_MONITORPOWER, 2 = off
    SendMessageTimeout((IntPtr)0xFFFF, 0x0112, (IntPtr)0xF170, (IntPtr)2, 0x0002, 1000, out r);
  }
}
"@
[JamScreen]::Off()
