"""Attach a background PTY driver to an owned, windowless console.

pywinpty allocates and then hides a normal console when its caller has none.
Under Windows Terminal delegation that can leave empty visible windows. A
console created with CREATE_NO_WINDOW avoids visible allocation entirely.
Existing consoles and processes are never modified or closed.
"""
import atexit
import ctypes as c
from ctypes import wintypes as w
import os
import time


def ensure_headless_console():
    if os.name != "nt":
        return False
    k = c.WinDLL("kernel32", use_last_error=True)
    k.GetConsoleWindow.restype = w.HWND
    console_pids = (w.DWORD * 1)()
    if k.GetConsoleWindow() or k.GetConsoleProcessList(console_pids, 1):
        return False
    handle = w.HANDLE

    class Startup(c.Structure):
        _fields_ = [("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR), ("title", w.LPWSTR),
                    ("x", w.DWORD), ("y", w.DWORD), ("width", w.DWORD), ("height", w.DWORD),
                    ("cols", w.DWORD), ("rows", w.DWORD), ("fill", w.DWORD), ("flags", w.DWORD),
                    ("show", w.WORD), ("reserved_size", w.WORD), ("reserved_bytes", c.c_void_p),
                    ("stdin", handle), ("stdout", handle), ("stderr", handle)]

    class Process(c.Structure):
        _fields_ = [("process", handle), ("thread", handle), ("pid", w.DWORD), ("tid", w.DWORD)]

    k.CloseHandle.argtypes = [handle]
    k.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, c.c_void_p, c.c_void_p, w.BOOL, w.DWORD, c.c_void_p, w.LPCWSTR, c.POINTER(Startup), c.POINTER(Process)]
    k.AttachConsole.argtypes = [w.DWORD]
    k.GetStdHandle.argtypes = [w.DWORD]
    k.GetStdHandle.restype = handle
    k.SetStdHandle.argtypes = [w.DWORD, handle]
    k.TerminateProcess.argtypes = [handle, w.UINT]
    process = Process()
    attached = False

    def checked(ok):
        if not ok:
            raise c.WinError(c.get_last_error())

    def cleanup():
        nonlocal attached
        # Release only this driver's attachment and its own idle helper.
        if attached:
            k.FreeConsole()
            attached = False
        if process.process:
            k.TerminateProcess(process.process, 0)
            k.CloseHandle(process.process)
            process.process = None

    try:
        startup = Startup()
        startup.cb = c.sizeof(Startup)
        startup.flags = 1  # STARTF_USESHOWWINDOW, SW_HIDE as defense in depth
        cmd = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "cmd.exe")
        command = c.create_unicode_buffer('"' + cmd + '" /d /q /c "pause >nul"')
        checked(k.CreateProcessW(cmd, command, None, None, False, 0x08000000, None, None, c.byref(startup), c.byref(process)))
        k.CloseHandle(process.thread)
        standard_handles = [(n, k.GetStdHandle(n)) for n in (-10, -11, -12)]
        # The child's console can become available after CreateProcess returns.
        for attempt in range(100):
            if k.AttachConsole(process.pid):
                attached = True
                break
            error = c.get_last_error()
            if error not in (6, 31, 87) or attempt == 99:
                raise c.WinError(error)
            time.sleep(0.01)
        for n, h in standard_handles:
            checked(k.SetStdHandle(n, h))
        atexit.register(cleanup)
        return True
    except BaseException:
        cleanup()
        raise
