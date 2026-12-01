#!/usr/bin/env bash
# Install (or update) the Moon Base host collector.
#
#   sudo ./host/install.sh /path/to/collector.env
#
# collector.env sets MOON_BASE_URL, MOUNTS and SMART_DEVICES (see
# collector.env.example). The bearer token is read from stdin the first time,
# or kept if /etc/moon-base/token already exists:
#
#   printf '%s' "$TOKEN" | sudo ./host/install.sh collector.env
#
# The collector is what keeps the API pod free of host access: it reads the
# host, the pod only receives what it sends.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${1:?usage: sudo $0 /path/to/collector.env}"

[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE: not found" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
if grep -q '^SMART_DEVICES=..*' "$ENV_FILE" && ! [ -x /usr/sbin/smartctl ]; then
  echo "installing smartmontools"; apt-get install -y smartmontools
fi

install -d -m 0755 /etc/moon-base /usr/local/lib/moon-base
install -m 0644 "$ENV_FILE" /etc/moon-base/collector.env
if [ ! -s /etc/moon-base/token ]; then
  if [ -t 0 ]; then
    echo "no token: pipe it in (see the header of this script)" >&2; exit 1
  fi
  umask 077
  tr -d '\r\n' > /etc/moon-base/token
  [ "$(wc -c < /etc/moon-base/token)" -ge 32 ] || { rm -f /etc/moon-base/token; echo "token too short" >&2; exit 1; }
fi
chown root:root /etc/moon-base/token
chmod 0600 /etc/moon-base/token

install -m 0755 "$HERE/moon-base-collect.py" /usr/local/lib/moon-base/moon-base-collect.py
install -m 0644 "$HERE/moon-base-collect.service" /etc/systemd/system/moon-base-collect.service

systemctl daemon-reload
systemctl enable moon-base-collect.service
systemctl restart moon-base-collect.service
sleep 2
systemctl --no-pager --lines=5 status moon-base-collect.service || true
