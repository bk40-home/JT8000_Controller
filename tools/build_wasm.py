#!/usr/bin/env python3
"""Build web/wasm/jtcore.wasm: the engine core's conversions for the LIBRARY page as a web page.
GitHub Pages H-2, Kris 3 Dec 2026 (juce-ui/web-hosting-proposal-2026-12-02.md H3b).

  pip install ziglang                                   once (zig's C++ compiler, about 50 MB; no Emscripten needed)
  python tools/build_wasm.py                            engine from JT_ENGINE_DIR, else ../Jteensy8000
  python tools/build_wasm.py --engine PATH --out FILE   (the Pages workflow)

wasm/jt_core_wasm.cpp (the same conversion as Source/JtLibraryHost.cpp) + the engine files it needs, compiled with
`zig c++ -target wasm32-wasi` as a reactor: no imports, no JS glue; the page instantiates it directly
(library/adapter-jt8000.js). The .wasm is a build product: git ignores it, the Pages workflow builds it."""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web/wasm/jtcore.wasm"
# The engine files the conversion links against (JpMap -> ParameterStore -> Curves; Performance -> Patch -> Crc32).
ENGINE_FILES = ["src/core/JpMap.cpp", "src/core/Performance.cpp", "src/core/Patch.cpp", "src/core/ParameterStore.cpp",
                "src/core/dsp/Crc32.cpp", "src/core/dsp/Curves.cpp", "src/gen/FactoryBank.cpp"]


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def main():
    engine = Path(arg("--engine", os.environ.get("JT_ENGINE_DIR") or ROOT.parent / "Jteensy8000")).resolve()
    out = Path(arg("--out", OUT)).resolve()
    missing = [f for f in ENGINE_FILES if not (engine / f).exists()]
    if missing:
        raise SystemExit(f"build_wasm: not in {engine}: {missing} (--engine PATH, or JT_ENGINE_DIR)")
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = [sys.executable, "-m", "ziglang", "c++", "-target", "wasm32-wasi", "-O2", "-std=c++17",
           "-fno-exceptions", "-fno-rtti", "-mexec-model=reactor", "-s",
           "-DJT_TESTING",                                     # the engine's host build (no Teensy headers)
           f"-I{engine / 'src'}", f"-I{engine / 'test'}", f"-I{ROOT / 'wasm'}",
           str(ROOT / "wasm/jt_core_wasm.cpp"), *[str(engine / f) for f in ENGINE_FILES]]
    try:
        # zig sets the output executable, which some mounted / synced folders refuse: build in temp, then copy
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run(cmd + ["-o", str(Path(tmp) / "jtcore.wasm")], check=True)
            shutil.copyfile(Path(tmp) / "jtcore.wasm", out)
    except FileNotFoundError:
        raise SystemExit("build_wasm: Python not found?")
    except subprocess.CalledProcessError as e:
        raise SystemExit(f"build_wasm: the compile failed ({e.returncode}); is zig there? pip install ziglang")
    print(f"build_wasm: {out} ({out.stat().st_size} bytes) from {engine}")


if __name__ == "__main__":
    main()
