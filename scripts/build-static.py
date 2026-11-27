"""Copy only browser assets for a static training deployment."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parent.parent
output = root / 'dist'
output.mkdir(exist_ok=True)
for name in ['index.html', 'appearance.js', 'board.js', 'board.css', 'dispatch-core.js', 'workspace.js', 'workspace.css', 'sw.js', 'dispatch.svg', 'dispatch-192.png', 'dispatch-512.png', 'manifest.webmanifest']:
    shutil.copy2(root / name, output / name)
(output / '.nojekyll').write_text('')
print('Static frontend assets built in dist/.')
