#!/usr/bin/env bash
# Останавливает 3D-вьювер на порту 8766. Чужие процессы не трогает.
set -euo pipefail
# systemctl stop не даёт Restart=always тут же поднять процесс снова.
if systemctl --user cat house-light-viewer.service >/dev/null 2>&1; then
  systemctl --user stop house-light-viewer.service || true
fi
killed=0
while read -r pid cmd; do
  case "$cmd" in
    *"serve-viewer.py"*|\
    "python3 -m http.server 8766 --bind 0.0.0.0"*|\
    "python3 -m http.server 8766 --bind 127.0.0.1"*)
      kill "$pid" 2>/dev/null || true
      killed=1
      ;;
  esac
done < <(ps -eo pid=,cmd=)
if [[ "$killed" == 0 ]]; then
  echo "not running"
  exit 0
fi
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! ss -ltn | grep -q ':8766'; then
    echo "stopped"
    exit 0
  fi
  sleep 0.1
done
echo "failed to stop http://127.0.0.1:8766/" >&2
exit 1
