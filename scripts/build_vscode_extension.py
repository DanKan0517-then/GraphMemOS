"""
Packages integrations/vscode-extension as a .vsix (no network, no vsce)
so it can be installed into your normal VS Code window and run on every
launch:  python3 scripts/build_vscode_extension.py --install
"""
import json
import os
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXT = os.path.join(ROOT, "integrations", "vscode-extension")
OUT_DIR = os.path.join(ROOT, "data", "build")

pkg = json.load(open(os.path.join(EXT, "package.json")))
ident = f"{pkg['publisher']}.{pkg['name']}"
vsix = os.path.join(OUT_DIR, f"{pkg['name']}-{pkg['version']}.vsix")

MANIFEST = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="{pkg['name']}" Version="{pkg['version']}" Publisher="{pkg['publisher']}" />
    <DisplayName>{pkg['displayName']}</DisplayName>
    <Description xml:space="preserve">{pkg['description']}</Description>
    <Categories>Other</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{pkg['engines']['vscode']}" />
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" /></Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
"""
CONTENT_TYPES = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
"""


def build():
    os.makedirs(OUT_DIR, exist_ok=True)
    with zipfile.ZipFile(vsix, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        z.writestr("extension.vsixmanifest", MANIFEST)
        z.write(os.path.join(EXT, "package.json"), "extension/package.json")
        z.write(os.path.join(EXT, "extension.js"), "extension/extension.js")
        z.writestr("extension/graphmemos-root.json", json.dumps({"root": ROOT}))
    print(f"built {vsix}")
    return vsix


def code_cli():
    for p in ("/usr/local/bin/code", "/opt/homebrew/bin/code",
              "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"):
        if os.path.exists(p):
            return p
    return shutil.which("code")


if __name__ == "__main__":
    path = build()
    if "--install" in sys.argv:
        cli = code_cli()
        if not cli:
            sys.exit("VS Code's `code` command wasn't found — install the .vsix via Extensions › … › Install from VSIX")
        r = subprocess.run([cli, "--install-extension", path, "--force"], capture_output=True, text=True)
        print(r.stdout.strip() or r.stderr.strip())
        if r.returncode:
            sys.exit(r.returncode)
        print(f"installed {ident} — run 'Developer: Reload Window' in open VS Code windows to activate it")
