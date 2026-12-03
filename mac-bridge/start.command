#!/bin/zsh
# 더블클릭하면 자린고비 검색 서버를 켜요. 이 창을 닫으면 꺼져요.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
caffeinate -dimsu -w $$ &
echo "자린고비 검색 서버를 켜는 중… (이 창은 발표 끝날 때까지 열어 두세요)"
node server.mjs --tunnel
