"""Build the shareable static dashboard with a local CSV worker."""
from pathlib import Path
from hashlib import sha256
import json
import shutil
import argparse

from tracemind.api import STATIC, demo_result

ROOT = Path(__file__).resolve().parents[1]


def build(output: Path) -> None:
    # Keep the HTML, JS, stylesheet and worker on the same release after redeploys.
    assets = ("app.js", "style.css", "charts.js", "forest-worker.js")
    version = sha256(b"".join((STATIC / asset).read_bytes() for asset in assets)).hexdigest()[:16]
    target = output / "static" / version
    target.mkdir(exist_ok=True, parents=True)
    for asset in assets:
        source = (STATIC / asset).read_text(encoding="utf-8")
        source = source.replace("./static/forest-worker.js", f"./static/{version}/forest-worker.js")
        (target / asset).write_text(source, encoding="utf-8")
    for sample in ("baseline.csv", "observed.csv"):
        shutil.copyfile(ROOT / "data" / sample, output / sample)
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    data = json.dumps(demo_result(), separators=(",", ":")).replace("<", "\\u003c")
    html = html.replace('type="application/json">null</script>',
                        f'data-mode="browser" type="application/json">{data}</script>')
    for name in ("baseline", "observed"):
        html = html.replace(f"/api/demo-data?dataset={name}", f"./{name}.csv")
    html = html.replace('href="/docs"', 'href="https://github.com/rakshatpandey2408-cmd/TraceMind-AI"')
    html = html.replace('>API docs</a>', '>Source on GitHub</a>')
    html = html.replace('<p>Use at least 40', '<p>Analysis runs in this browser. Files stay on your device. '
                        'The browser trains a separate forest, so flags can differ from the Python demo.</p>'
                        '<p>Use at least 40')
    html = html.replace('"/static/', f'"./static/{version}/')
    (output / "index.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    build(parser.parse_args().output)
