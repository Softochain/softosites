#!/bin/bash
# Builds ../softochain-ai-builder.zip containing only runtime files under a softochain-ai-builder/ folder.
set -e
cd "$(dirname "$0")/.."
OUT="${1:-softochain-ai-builder.zip}"
rm -rf /tmp/scaib-pkg && mkdir -p /tmp/scaib-pkg/softochain-ai-builder
cp -r softochain-ai-builder.php softochain-ai-builder-mu-loader.php uninstall.php readme.txt MU-PLUGIN.md includes assets languages /tmp/scaib-pkg/softochain-ai-builder/
(cd /tmp/scaib-pkg && python -c "
import zipfile,os,sys
z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED)
for r,_,fs in os.walk('softochain-ai-builder'):
    for f in fs: z.write(os.path.join(r,f))
z.close()" "$(cd - >/dev/null; pwd)/$OUT")
echo "built $OUT"
