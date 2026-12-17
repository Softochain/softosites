#!/bin/bash
# Builds softochain-ai-builder-pro.zip (runtime files only, inside a softochain-ai-builder-pro/ folder).
set -e
cd "$(dirname "$0")/.."
OUT="${1:-softochain-ai-builder-pro.zip}"
rm -rf /tmp/scaibp-pkg && mkdir -p /tmp/scaibp-pkg/softochain-ai-builder-pro
cp -r softochain-ai-builder-pro.php uninstall.php README.md includes mu /tmp/scaibp-pkg/softochain-ai-builder-pro/
(cd /tmp/scaibp-pkg && python -c "
import zipfile,os,sys
z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED)
for r,_,fs in os.walk('softochain-ai-builder-pro'):
    for f in fs: z.write(os.path.join(r,f))
z.close()" "$(cd - >/dev/null; pwd)/$OUT")
echo "built $OUT"
