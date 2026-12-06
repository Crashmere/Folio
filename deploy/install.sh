#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077
if [[ $EUID -ne 0 || $# -ne 2 ]]; then
  echo 'Usage: install.sh <linux-binary> <deploy-public-key.pub>' >&2
  exit 64
fi
app=/opt/folio
binary=$(realpath "$1")
public_key=$(realpath "$2")
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ -r /etc/server-maintenance-host && $(< /etc/server-maintenance-host) == nas ]] || { echo 'Folio installation targets NAS.' >&2; exit 1; }
exec 8>/run/lock/server-maintenance.lock
flock -s -n 8 || { echo 'A full backup or maintenance operation is running.' >&2; exit 75; }
exec 9>/run/lock/folio-deploy.lock
flock -n 9 || { echo 'Another Folio installation or release is running.' >&2; exit 75; }
for path in "$app" /etc/systemd/system/folio.service /etc/nginx/app-locations/folio.conf /etc/sudoers.d/folio-deploy /opt/serverportal/registry.d/folio.json; do
  [[ ! -e $path && ! -L $path ]] || { echo "Installation already exists: $path" >&2; exit 1; }
done
if id folio >/dev/null 2>&1 || id folio-deploy >/dev/null 2>&1; then echo 'Account already exists.' >&2; exit 1; fi
test -f "$binary"
[[ -x /opt/serverportal/bin/portal && -f /opt/server-context/scripts/upgrade-state.py ]]
for tool in jq curl ss nginx ssh-keygen visudo; do command -v "$tool" >/dev/null; done
ssh-keygen -l -f "$public_key" >/dev/null
if [[ $(wc -l < "$public_key") -ne 1 ]] || ! grep -q '^ssh-ed25519 ' "$public_key"; then
  echo 'Expected one Ed25519 public key.' >&2
  exit 64
fi
[[ -z $(ss -H -ltn 'sport = :18090') ]] || { echo 'Port 18090 is in use.' >&2; exit 1; }
# The existing private Portal configuration is the source of trusted Origins.
origins=$(jq -er '.origins | if type == "array" and length > 0 and all(.[]; type == "string" and test("^https://[^/[:space:],]+$")) then join(",") else error("Expected nonempty HTTPS origins") end' /opt/serverportal/config/portal.json)
useradd --system --home-dir "$app" --shell /usr/sbin/nologin folio
install -d -m 0755 "$app" "$app/bin" "$app/config" "$app/releases"
install -d -m 0700 -o folio -g folio "$app/data"
install -m 0755 "$binary" "$app/bin/folio"
install -m 0644 "$scripts/nginx-location.conf" "$scripts/folio.service" "$app/config/"
printf 'FOLIO_ORIGINS=%s\n' "$origins" > "$app/config/folio.env"
chmod 0600 "$app/config/folio.env"
bash "$scripts/setup-deploy.sh" "$public_key"
systemctl link "$app/config/folio.service"
systemctl daemon-reload
systemctl enable --now folio.service
curl --fail --silent --retry 10 --retry-delay 1 --retry-connrefused --max-time 5 http://127.0.0.1:18090/healthz
runuser -u folio -- "$app/bin/folio" check --data "$app/data"
ln -s "$app/config/nginx-location.conf" /etc/nginx/app-locations/folio.conf
if ! nginx -t; then
  rm -- /etc/nginx/app-locations/folio.conf
  echo 'Nginx validation failed; the new link was removed.' >&2
  exit 1
fi
systemctl reload nginx
echo 'Folio installed on NAS. Publish its Portal declaration and synchronize documents next.'
