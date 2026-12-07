"""Validate Marquee Max source syntax and direct-stream routing."""
import ast
from pathlib import Path
import subprocess
import sys
root = Path(__file__).resolve().parent
sources = list((root / "api").rglob("*.py"))
for source in sources:
    ast.parse(source.read_text(), filename=str(source))
subprocess.run([sys.executable, str(root / "test_stream_routing.py")], check=True)
print(f"{len(sources)} backend source files checked.")
