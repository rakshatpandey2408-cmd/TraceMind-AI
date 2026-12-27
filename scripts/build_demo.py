"""Create a standalone, interactive HTML snapshot of the synthetic demo."""
import json
from pathlib import Path

from tracemind.api import STATIC, demo_result


def build_demo() -> str:
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    styles = (STATIC / "style.css").read_text(encoding="utf-8")
    html = html.replace('<link rel="stylesheet" href="/static/style.css">', f"<style>{styles}</style>")
    for name in ("charts", "app"):
        script = (STATIC / f"{name}.js").read_text(encoding="utf-8")
        html = html.replace(f'<script src="/static/{name}.js"></script>', f"<script>{script}</script>")
    data = json.dumps(demo_result(), separators=(",", ":")).replace("<", "\\u003c")
    return html.replace('type="application/json">null</script>', f'type="application/json">{data}</script>')


if __name__ == "__main__":
    output = Path(__file__).resolve().parents[1] / "TraceMind-Demo.html"
    output.write_text(build_demo(), encoding="utf-8")
    print(output.name)
