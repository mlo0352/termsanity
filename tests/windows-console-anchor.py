"""Hosted-only test of an unattached driver using the installed pywinpty."""
import ctypes as c
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
sys.dont_write_bytecode = True

if not (os.environ.get("GITHUB_ACTIONS") == "true" and os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and os.environ.get("CI")):
    raise RuntimeError("Console/window checks require a hosted test machine.")

if "--child" not in sys.argv:
    result = subprocess.run([sys.executable, __file__, "--child"], capture_output=True, text=True,
                            creationflags=subprocess.CREATE_NO_WINDOW, timeout=40)
    if result.returncode:
        raise RuntimeError(result.stderr + result.stdout)
    value = json.loads(result.stdout)
    assert value["anchor_created"] and value["same_console_after_pty"] and value["output_received"]
    print(json.dumps(value))
else:
    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.GetConsoleWindow.restype = c.c_void_p
    c.windll.user32.GetForegroundWindow.restype = c.c_void_p
    c.windll.user32.IsWindowVisible.argtypes = [c.c_void_p]
    def console_processes():
        pids = (c.c_ulong * 64)()
        count = kernel.GetConsoleProcessList(pids, len(pids))
        return list(pids[:count])
    assert not kernel.GetConsoleWindow(), "the fixture must start without a console"
    # CREATE_NO_WINDOW may still attach a windowless console on newer Windows.
    # Detach this fixture only to exercise the allocator path deterministically.
    kernel.FreeConsole()
    assert not console_processes(), "the fixture must start unattached"
    before = c.windll.user32.GetForegroundWindow()
    spec = importlib.util.spec_from_file_location("console_anchor", Path(__file__).parent.parent / "scripts/windows_console_anchor.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    created = module.ensure_headless_console()
    anchor_processes = console_processes()
    assert created and os.getpid() in anchor_processes, (created, anchor_processes)
    assert not kernel.GetConsoleWindow() or not c.windll.user32.IsWindowVisible(kernel.GetConsoleWindow())
    assert not module.ensure_headless_console(), "a second call must retain the existing attachment"
    assert not kernel.AllocConsole(), "pywinpty must find an existing console rather than allocate a visible one"
    from winpty import PtyProcess
    proc = PtyProcess.spawn([os.path.join(os.environ["SystemRoot"], "System32/cmd.exe"), "/d", "/q"], dimensions=(25, 80))
    finished = threading.Event()
    output = []
    def read():
        try:
            while True:
                output.append(proc.read())
                if "CONSOLE_ANCHOR_OK" in "".join(output):
                    finished.set()
                    return
        except EOFError:
            return
    threading.Thread(target=read, daemon=True).start()
    proc.write("echo CONSOLE_ANCHOR_OK\r\n")
    try:
        assert finished.wait(15), "the real pseudoterminal must retain input/output"
        assert os.getpid() in console_processes()
        assert not kernel.GetConsoleWindow() or not c.windll.user32.IsWindowVisible(kernel.GetConsoleWindow())
        assert c.windll.user32.GetForegroundWindow() == before, "worker startup must preserve foreground focus"
    finally:
        proc.close(force=True)
    print(json.dumps({"anchor_created": created, "same_console_after_pty": True, "output_received": True}))
