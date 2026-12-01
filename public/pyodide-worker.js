/**
 * pyodide-worker.js — 在浏览器 Web Worker 中运行真实的 CPython (Pyodide WASM)。
 * 隔离文件系统并按每次运行清空工作目录，避免跨次遗留文件污染。
 */
"use strict";

let pyodideReady = null;
const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/";

function loadEngine() {
  if (!pyodideReady) {
    pyodideReady = (async () => {
      postMessage({ type: "status", state: "loading" });
      importScripts(PYODIDE_BASE + "pyodide.js");
      const pyodide = await loadPyodide({ indexURL: PYODIDE_BASE });
      await pyodide.runPythonAsync(`
import sys, io, os, shutil, traceback
os.makedirs("/tmp/work", exist_ok=True)
`);
      postMessage({ type: "status", state: "ready" });
      return pyodide;
    })().catch((err) => {
      pyodideReady = null;
      throw err;
    });
  }
  return pyodideReady;
}

self.onmessage = async ({ data }) => {
  if (!data || data.type !== "run") return;
  const started = Date.now();
  try {
    const pyodide = await loadEngine();
    pyodide.globals.set("__user_code", String(data.code || ""));
    pyodide.globals.set("__user_stdin", String(data.stdin || ""));
    await pyodide.runPythonAsync(`
import sys, io, os, shutil, traceback

_work_dir = "/tmp/work"
if os.path.exists(_work_dir):
    shutil.rmtree(_work_dir, ignore_errors=True)
os.makedirs(_work_dir, exist_ok=True)
os.chdir(_work_dir)

_out_buf = io.StringIO()
_err_buf = io.StringIO()
_old_in, _old_out, _old_err = sys.stdin, sys.stdout, sys.stderr
sys.stdin = io.StringIO(__user_stdin)
sys.stdout = _out_buf
sys.stderr = _err_buf

_run_status = "success"
_run_ns = {"__name__": "__main__"}
try:
    _compiled = compile(__user_code, "main.py", "exec")
    exec(_compiled, _run_ns)
except SyntaxError as exc:
    _run_status = "compile-error"
    traceback.print_exception(type(exc), exc, exc.__traceback__, file=_err_buf)
except SystemExit as exc:
    _code = exc.code
    if _code not in (None, 0):
        _run_status = "runtime-error"
        _err_buf.write(str(_code) + "\\n")
except BaseException as exc:
    _run_status = "runtime-error"
    traceback.print_exception(type(exc), exc, exc.__traceback__, file=_err_buf)
finally:
    sys.stdin, sys.stdout, sys.stderr = _old_in, _old_out, _old_err

__res_status = _run_status
__res_stdout = _out_buf.getvalue()
__res_stderr = _err_buf.getvalue()
`);
    const status = pyodide.globals.get("__res_status");
    const stdout = pyodide.globals.get("__res_stdout");
    const stderr = pyodide.globals.get("__res_stderr");
    postMessage({
      id: data.id,
      status,
      stdout,
      stderr,
      durationMs: Date.now() - started
    });
  } catch (err) {
    postMessage({
      id: data.id,
      initError: true,
      error: err?.message || String(err)
    });
  }
};
