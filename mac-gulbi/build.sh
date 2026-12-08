#!/bin/zsh
# 굴비 위젯 빌드: main.swift 를 컴파일해서 GulbiDesk.app 을 만든다. (Xcode 없이 Command Line Tools 만 있으면 된다)
# 사용법: ./build.sh          → 빌드만
#         ./build.sh --run    → 빌드 후 실행 중인 위젯을 바꿔서 다시 실행
set -e
cd "$(dirname "$0")"

# 컴파일러와 맞는 macOS SDK 고르기
SDK_DIR=/Library/Developer/CommandLineTools/SDKs
SDK=""
for candidate in $(ls -d $SDK_DIR/MacOSX[0-9]*.sdk 2>/dev/null | sort -rV); do
  if echo 'print(1)' | swiftc -sdk "$candidate" -o /dev/null - >/dev/null 2>&1; then
    SDK="$candidate"; break
  fi
done
[[ -z "$SDK" ]] && SDK=$(xcrun --show-sdk-path)
echo "SDK: $SDK"

mkdir -p GulbiDesk.app/Contents/MacOS
cp Info.plist GulbiDesk.app/Contents/Info.plist
mkdir -p GulbiDesk.app/Contents/Resources
cp default-item.png GulbiDesk.app/Contents/Resources/
swiftc -O -sdk "$SDK" main.swift -o GulbiDesk.app/Contents/MacOS/GulbiDesk.new
mv GulbiDesk.app/Contents/MacOS/GulbiDesk.new GulbiDesk.app/Contents/MacOS/GulbiDesk
codesign --force --sign - GulbiDesk.app
echo "빌드 완료: $(pwd)/GulbiDesk.app"

if [[ "$1" == "--run" ]]; then
  pkill -f GulbiDesk.app/Contents/MacOS/GulbiDesk || true
  sleep 0.5
  open GulbiDesk.app
fi
