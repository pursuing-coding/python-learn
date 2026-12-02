/**
 * pyodide-worker.js — 在浏览器 Web Worker 中运行真实的 CPython (Pyodide WASM)。
 * 隔离文件系统并按每次运行清空工作目录，避免跨次遗留文件污染。
 */
"use strict";

let pyodideReady = null;
const PYODIDE_BASES = [
  "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/",
  "https://fastly.jsdelivr.net/pyodide/v0.27.5/full/"
];
const MAX_OUTPUT_CHARS = 12_000;

function loadEngine() {
  if (!pyodideReady) {
    pyodideReady = (async () => {
      postMessage({ type: "status", state: "loading" });
      let lastError = null;
      for (const base of PYODIDE_BASES) {
        try {
          importScripts(base + "pyodide.js");
          const pyodide = await loadPyodide({ indexURL: base });
          await pyodide.runPythonAsync(`
import sys, io, os, shutil, traceback
os.makedirs("/tmp/work", exist_ok=True)
`);
          postMessage({ type: "status", state: "ready" });
          return pyodide;
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError || new Error("Unable to load Pyodide from any CDN.");
    })().catch((err) => {
      pyodideReady = null;
      throw err;
    });
  }
  return pyodideReady;
}

self.onmessage = async ({ data }) => {
  if (!data) return;
  if (data.type === "warmup") {
    loadEngine().catch(() => {});
    return;
  }
  if (data.type !== "run") return;
  const started = Date.now();
  try {
    const pyodide = await loadEngine();
    pyodide.globals.set("__user_code", String(data.code || ""));
    pyodide.globals.set("__user_stdin", String(data.stdin || ""));
    pyodide.globals.set("__max_output_chars", MAX_OUTPUT_CHARS);
    await pyodide.runPythonAsync(`
import sys, io, os, shutil, traceback

class _OutputLimitError(BaseException):
    pass

class _BoundedWriter:
    def __init__(self, limit):
        self._limit = limit
        self._chunks = []
        self._length = 0
        self._overflow = False

    def write(self, text):
        text = str(text)
        if not text:
            return 0
        if self._length + len(text) > self._limit:
            remaining = self._limit - self._length
            if remaining > 0:
                self._chunks.append(text[:remaining])
                self._length = self._limit
            self._overflow = True
            raise _OutputLimitError()
        self._chunks.append(text)
        self._length += len(text)
        return len(text)

    def flush(self):
        pass

    def isatty(self):
        return False

    def getvalue(self):
        return "".join(self._chunks)

_work_dir = "/tmp/work"
if os.path.exists(_work_dir):
    shutil.rmtree(_work_dir, ignore_errors=True)
os.makedirs(_work_dir, exist_ok=True)
os.chdir(_work_dir)

_out_buf = _BoundedWriter(__max_output_chars)
_err_buf = _BoundedWriter(__max_output_chars)
_old_in, _old_out, _old_err = sys.stdin, sys.stdout, sys.stderr
_added_work_path = _work_dir not in sys.path
if _added_work_path:
    sys.path.insert(0, _work_dir)
sys.stdin = io.StringIO(__user_stdin)
sys.stdout = _out_buf
sys.stderr = _err_buf

_run_status = "success"
_limit_msg = ""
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
except _OutputLimitError:
    _run_status = "output-limit"
    _limit_msg = f"程序输出超过 {__max_output_chars} 个字符，已停止。"
except BaseException as exc:
    _run_status = "runtime-error"
    _tb = exc.__traceback__.tb_next if exc.__traceback__ and exc.__traceback__.tb_next else exc.__traceback__
    try:
        traceback.print_exception(type(exc), exc, _tb, file=_err_buf)
    except _OutputLimitError:
        _run_status = "output-limit"
        _limit_msg = f"程序输出超过 {__max_output_chars} 个字符，已停止。"
finally:
    sys.stdin, sys.stdout, sys.stderr = _old_in, _old_out, _old_err
    if _added_work_path and _work_dir in sys.path:
        sys.path.remove(_work_dir)
    for _mod_name in [
        _name for _name, _mod in list(sys.modules.items())
        if isinstance(getattr(_mod, "__file__", None), str) and _mod.__file__.startswith(_work_dir)
    ]:
        sys.modules.pop(_mod_name, None)

__res_status = _run_status
__res_stdout = _out_buf.getvalue()
__res_stderr = "\\n".join(part for part in (_err_buf.getvalue(), _limit_msg) if part)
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
