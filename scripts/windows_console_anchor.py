"""Give a background PTY driver a hidden console before pywinpty initializes.

pywinpty allocates and then hides a normal console when its caller has none.
Under Windows Terminal delegation that can leave empty visible windows. An
already attached, owned headless ConPTY avoids that allocation entirely.
Existing consoles and processes are never modified or closed.
"""
import atexit
import ctypes as c
from ctypes import wintypes as w
import os
import threading


def ensure_headless_console():
    if os.name != "nt":
        return False
    k = c.WinDLL("kernel32", use_last_error=True)
    k.GetConsoleWindow.restype = w.HWND
    console_pids = (w.DWORD * 1)()
    if k.GetConsoleWindow() or k.GetConsoleProcessList(console_pids, 1):
        return False
    handle = w.HANDLE
    size = c.c_size_t

    class Coord(c.Structure):
        _fields_ = [("x", c.c_short), ("y", c.c_short)]

    class Startup(c.Structure):
        _fields_ = [("cb", w.DWORD), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR), ("title", w.LPWSTR),
                    ("x", w.DWORD), ("y", w.DWORD), ("width", w.DWORD), ("height", w.DWORD),
                    ("cols", w.DWORD), ("rows", w.DWORD), ("fill", w.DWORD), ("flags", w.DWORD),
                    ("show", w.WORD), ("reserved_size", w.WORD), ("reserved_bytes", c.c_void_p),
                    ("stdin", handle), ("stdout", handle), ("stderr", handle)]

    class Extended(c.Structure):
        _fields_ = [("startup", Startup), ("attributes", c.c_void_p)]

    class Process(c.Structure):
        _fields_ = [("process", handle), ("thread", handle), ("pid", w.DWORD), ("tid", w.DWORD)]

    k.CreatePipe.argtypes = [c.POINTER(handle), c.POINTER(handle), c.c_void_p, w.DWORD]
    k.CloseHandle.argtypes = [handle]
    k.CreatePseudoConsole.argtypes = [Coord, handle, handle, w.DWORD, c.POINTER(handle)]
    k.CreatePseudoConsole.restype = c.c_long
    k.ClosePseudoConsole.argtypes = [handle]
    k.InitializeProcThreadAttributeList.argtypes = [c.c_void_p, w.DWORD, w.DWORD, c.POINTER(size)]
    k.UpdateProcThreadAttribute.argtypes = [c.c_void_p, w.DWORD, size, c.c_void_p, size, c.c_void_p, c.c_void_p]
    k.DeleteProcThreadAttributeList.argtypes = [c.c_void_p]
    k.CreateProcessW.argtypes = [w.LPCWSTR, w.LPWSTR, c.c_void_p, c.c_void_p, w.BOOL, w.DWORD, c.c_void_p, w.LPCWSTR, c.c_void_p, c.POINTER(Process)]
    k.AttachConsole.argtypes = [w.DWORD]
    k.GetStdHandle.argtypes = [w.DWORD]
    k.GetStdHandle.restype = handle
    k.SetStdHandle.argtypes = [w.DWORD, handle]
    k.TerminateProcess.argtypes = [handle, w.UINT]
    k.ReadFile.argtypes = [handle, c.c_void_p, w.DWORD, c.POINTER(w.DWORD), c.c_void_p]
    pipes = [handle() for _ in range(4)]
    console = handle()
    process = Process()
    attached = False

    def checked(ok):
        if not ok:
            raise c.WinError(c.get_last_error())

    def cleanup():
        nonlocal attached
        # Only this driver's attachment and its own idle anchor are released.
        if attached:
            k.FreeConsole()
            attached = False
        if process.process:
            k.TerminateProcess(process.process, 0)
            k.CloseHandle(process.process)
            process.process = None
        if console:
            k.ClosePseudoConsole(console)
            console.value = None
        for h in pipes:
            if h:
                k.CloseHandle(h)
                h.value = None

    try:
        checked(k.CreatePipe(c.byref(pipes[0]), c.byref(pipes[1]), None, 0))
        checked(k.CreatePipe(c.byref(pipes[2]), c.byref(pipes[3]), None, 0))
        result = k.CreatePseudoConsole(Coord(80, 25), pipes[0], pipes[3], 0, c.byref(console))
        if result < 0:
            raise OSError("Could not create the headless console: " + hex(result & 0xffffffff))
        needed = size()
        k.InitializeProcThreadAttributeList(None, 1, 0, c.byref(needed))
        attributes = c.create_string_buffer(needed.value)
        checked(k.InitializeProcThreadAttributeList(attributes, 1, 0, c.byref(needed)))
        try:
            checked(k.UpdateProcThreadAttribute(attributes, 0, 0x00020016, console, c.sizeof(handle), None, None))
            startup = Extended()
            startup.startup.cb = c.sizeof(Extended)
            startup.startup.flags = 1  # STARTF_USESHOWWINDOW, SW_HIDE
            startup.attributes = c.cast(attributes, c.c_void_p)
            cmd = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "cmd.exe")
            command = c.create_unicode_buffer('"' + cmd + '" /d /q /c "pause >nul"')
            checked(k.CreateProcessW(cmd, command, None, None, False, 0x00080000, None, None, c.byref(startup), c.byref(process)))
        finally:
            k.DeleteProcThreadAttributeList(attributes)
        k.CloseHandle(process.thread)
        standard_handles = [(n, k.GetStdHandle(n)) for n in (-10, -11, -12)]
        checked(k.AttachConsole(process.pid))
        attached = True
        for n, h in standard_handles:
            checked(k.SetStdHandle(n, h))
        # Drain terminal protocol queries/output so the idle anchor cannot block.
        def drain():
            buffer = c.create_string_buffer(4096)
            count = w.DWORD()
            while k.ReadFile(pipes[2], buffer, len(buffer), c.byref(count), None) and count.value:
                pass
        threading.Thread(target=drain, daemon=True).start()
        atexit.register(cleanup)
        return True
    except BaseException:
        # FreeConsole must never detach a console that predated this function.
        cleanup()
        raise
