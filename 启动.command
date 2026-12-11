#!/bin/zsh
# 双击启动「荔枝脆皮捏捏」。关闭终端窗口即停止本地服务。
set -e
cd "$(dirname "$0")"

URL="http://localhost:5173/"

# 已经在运行就直接打开页面，避免重复起服务。
if curl -sf -o /dev/null "$URL"; then
  open "$URL"
  echo "开发服务器已经在运行，已为你打开：$URL"
  exit 0
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "没有找到 pnpm。请先安装：npm install -g pnpm"
  read -r "?按回车退出..."
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "首次运行，正在安装依赖..."
  pnpm install
fi

# Vite 通常 1~2 秒就绪；稍后自动打开浏览器。
( sleep 2; open "$URL" ) &

echo "正在启动荔枝脆皮捏捏..."
echo "地址：$URL"
echo "关闭这个终端窗口即可停止服务。"
echo

pnpm dev
