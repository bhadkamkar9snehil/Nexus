#!/bin/zsh
# Compiles the screens of the Mac app into a test program: tools/mac-preview/build.sh [output]
cd "${0:A:h}/../.." || exit 1
out=${1:-dist/nexus-preview}
mkdir -p "${out:h}"
files=($PWD/mac/Sources/**/*.swift(N))
files=(${files:#*/main.swift})
objects=$(mktemp -d) && out=${out:a} main=$PWD/tools/mac-preview/main.swift && cd "$objects" || exit 1
xcrun swiftc -Onone -swift-version 6 -target arm64-apple-macos14.0 -enable-batch-mode -j8 -module-name Preview -c $files $main && xcrun swiftc -target arm64-apple-macos14.0 *.o -o "$out"
