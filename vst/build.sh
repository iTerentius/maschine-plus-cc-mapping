#!/bin/bash
# Builds the CC Bridge VST3s in an Ubuntu 22.04 container (glibc 2.35, like the Maschine+),
# then checks what they need from the device: glibc and libstdc++ symbol versions, shared libs.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
juce="${JUCE_DIR:-$HOME/code/JUCE}"
image=mplus-vst-build:22.04

docker build -q -t "$image" "$here/docker" >/dev/null
docker run --rm -u "$(id -u):$(id -g)" \
    -v "$here:/src" -v "$juce:/juce:ro" -w /src "$image" bash -c '
  set -e
  cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release >/dev/null
  cmake --build build
  # drop symbols the device never needs (about 12 MB -> 9.4 MB)
  for so in build/*_artefacts/Release/VST3/*.vst3/Contents/x86_64-linux/*.so; do strip --strip-unneeded "$so"; done
  for so in build/*_artefacts/Release/VST3/*.vst3/Contents/x86_64-linux/*.so; do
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
