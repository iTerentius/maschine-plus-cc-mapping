#!/bin/bash
# Builds the MPlus FX VST3s in an Ubuntu 22.04 container with Faust (glibc 2.35, like the
# Maschine+), then checks what each needs from the device.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
juce="${JUCE_DIR:-$HOME/code/JUCE}"
image=mplus-faust-build:22.04

docker image inspect mplus-vst-build:22.04 >/dev/null 2>&1 || docker build -q -t mplus-vst-build:22.04 "$here/../vst/docker" >/dev/null
docker build -q -t "$image" "$here/docker" >/dev/null
docker run --rm -u "$(id -u):$(id -g)" \
    -v "$here:/src" -v "$juce:/juce:ro" -w /src "$image" bash -c '
  set -e
  cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release >/dev/null
  cmake --build build
  for so in build/*_artefacts/Release/VST3/*.vst3/Contents/x86_64-linux/*.so; do
    strip --strip-unneeded "$so"
    echo "== $so"
    echo "   newest glibc:     $(objdump -T "$so" | grep -o "GLIBC_[0-9.]*" | sort -uV | tail -n 1)  (device: 2.35)"
    echo "   newest GLIBCXX:   $(objdump -T "$so" | grep -o "GLIBCXX_[0-9.]*" | sort -uV | tail -n 1)  (none expected: linked statically)"
    echo "   needs:            $(objdump -p "$so" | awk "/NEEDED/{print \$2}" | tr "\n" " ")"
  done'

mkdir -p "$here/dist"
rm -rf "$here/dist/"*.vst3
cp -r "$here"/build/*_artefacts/Release/VST3/*.vst3 "$here/dist/"
echo "VST3 bundles in $here/dist:"
ls "$here/dist"
