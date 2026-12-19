#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"

if [[ -f "$ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

SERVER_IP="${SERVER_IP:-192.168.1.116}"
PUBLIC_IP="${PUBLIC_IP:-82.64.242.65}"
DOT_HOSTNAME="${DOT_HOSTNAME:-dns.worldfp.com}"
WAYDROID_IP="${WAYDROID_IP:-192.168.240.1}"
RESET_CA=0

if [[ "${1:-}" == "--reset-ca" ]]; then
  RESET_CA=1
fi

CERTS_DIR="${SCRIPT_DIR}/certs"
CA_DIR="${CERTS_DIR}/ca"
DOT_DIR="${CERTS_DIR}/dot"
NGINX_DIR="${CERTS_DIR}/nginx"
PUBLIC_DIR="${CERTS_DIR}/public"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$CA_DIR" "$DOT_DIR" "$NGINX_DIR" "$PUBLIC_DIR"
chmod 700 "$CA_DIR"

CA_KEY="${CA_DIR}/starpoint-root-ca.key"
CA_CRT="${CA_DIR}/starpoint-root-ca.crt"
CA_SRL="${CA_DIR}/starpoint-root-ca.srl"

# 1. Generate reusable Root CA (only once unless --reset-ca is passed)
if [[ "$RESET_CA" -eq 1 || ! -f "$CA_KEY" || ! -f "$CA_CRT" ]]; then
  echo "Generating Starpoint local Root CA..."
  cat > "${TMP_DIR}/ca.cnf" <<'EOF'
[req]
distinguished_name = req_dn
x509_extensions = v3_ca
prompt = no

[req_dn]
C = FR
O = Starpoint Local
CN = Starpoint Local Root CA

[v3_ca]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
EOF
  openssl genrsa -out "$CA_KEY" 4096 2>/dev/null
  chmod 600 "$CA_KEY"
  openssl req -x509 -new -nodes -key "$CA_KEY" -sha256 -days 3650 \
    -config "${TMP_DIR}/ca.cnf" -out "$CA_CRT"
  chmod 644 "$CA_CRT"
  rm -f "$CA_SRL"
else
  echo "Reusing existing Root CA at ${CA_CRT}"
fi

# 2. Generate DoT leaf certificate only if no Let's Encrypt cert is already installed in certs/dot/
if [[ -f "${DOT_DIR}/dot.crt" ]] && openssl x509 -noout -issuer -in "${DOT_DIR}/dot.crt" 2>/dev/null | grep -q "Let's Encrypt"; then
  echo "Skipping self-signed DoT cert (Let's Encrypt cert already installed at ${DOT_DIR}/dot.crt)."
else
  echo "Generating DoT certificate for ${DOT_HOSTNAME} (${SERVER_IP}, ${WAYDROID_IP})..."
  cat > "${TMP_DIR}/dot.ext" <<EOF
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
subjectAltName = DNS:${DOT_HOSTNAME}, IP:${SERVER_IP}, IP:${WAYDROID_IP}
EOF
  openssl genrsa -out "${DOT_DIR}/dot.key" 2048 2>/dev/null
  openssl req -new -key "${DOT_DIR}/dot.key" -subj "/CN=${DOT_HOSTNAME}" -out "${TMP_DIR}/dot.csr"
  openssl x509 -req -in "${TMP_DIR}/dot.csr" -CA "$CA_CRT" -CAkey "$CA_KEY" -CAcreateserial -CAserial "$CA_SRL" \
    -out "${DOT_DIR}/dot.crt" -days 397 -sha256 -extfile "${TMP_DIR}/dot.ext" 2>/dev/null
  chmod 644 "${DOT_DIR}/dot.crt" "${DOT_DIR}/dot.key"
fi

# 3. Generate multi-SAN HTTPS certificate for Nginx (port 443)
echo "Generating Nginx multi-SAN certificate..."
cat > "${TMP_DIR}/nginx.ext" <<EOF
basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
subjectAltName = DNS:*.wdfp.kakaogames.com, DNS:na.wdfp.kakaogames.com, DNS:patch.wdfp.kakaogames.com, DNS:openapi-zinny3.game.kakao.com, DNS:openapi-zinny3.game.kakaogames.com, DNS:gc-openapi-zinny3.kakaogames.com, DNS:gc-infodesk-zinny3.kakaogames.com, DNS:starpoint.internal, DNS:${DOT_HOSTNAME}, IP:${SERVER_IP}, IP:${WAYDROID_IP}, IP:${PUBLIC_IP}
EOF
openssl genrsa -out "${NGINX_DIR}/server.key" 2048 2>/dev/null
openssl req -new -key "${NGINX_DIR}/server.key" -subj "/CN=na.wdfp.kakaogames.com" -out "${TMP_DIR}/nginx.csr"
openssl x509 -req -in "${TMP_DIR}/nginx.csr" -CA "$CA_CRT" -CAkey "$CA_KEY" -CAcreateserial -CAserial "$CA_SRL" \
  -out "${NGINX_DIR}/server.crt" -days 397 -sha256 -extfile "${TMP_DIR}/nginx.ext" 2>/dev/null
chmod 644 "${NGINX_DIR}/server.crt" "${NGINX_DIR}/server.key"

# 4. Export public CA + Android <hash>.0 + Magisk module zip (Android <=13 and 14+ APEX Conscrypt)
CA_HASH="$(openssl x509 -inform PEM -subject_hash_old -noout -in "$CA_CRT")"
rm -f "${PUBLIC_DIR}"/*.0
cp "$CA_CRT" "${PUBLIC_DIR}/starpoint-root-ca.crt"
{
  cat "$CA_CRT"
  openssl x509 -in "$CA_CRT" -text -noout
} > "${PUBLIC_DIR}/${CA_HASH}.0"
chmod 644 "${PUBLIC_DIR}/starpoint-root-ca.crt" "${PUBLIC_DIR}/${CA_HASH}.0"

MAGISK_BUILD="${TMP_DIR}/magisk"
mkdir -p "${MAGISK_BUILD}/system/etc/security/cacerts"
cp "${PUBLIC_DIR}/${CA_HASH}.0" "${MAGISK_BUILD}/system/etc/security/cacerts/${CA_HASH}.0"

cat > "${MAGISK_BUILD}/module.prop" <<EOF
id=starpoint-local-ca
name=Starpoint Local Root CA
version=v1.0
versionCode=1
author=local
description=Installs Starpoint Local Root CA (${CA_HASH}.0) into the system trust store (supports Android <=13 and Android 14+ Conscrypt APEX).
EOF

# Android 14+ loads system CAs from /apex/com.android.conscrypt/cacerts instead of /system/etc/security/cacerts.
cat > "${MAGISK_BUILD}/common_ca.sh" <<EOF
#!/system/bin/sh
CA_FILE="${CA_HASH}.0"
SRC="\$1/system/etc/security/cacerts"

inject_conscrypt() {
  [ -d /apex/com.android.conscrypt/cacerts ] || return 0
  [ -f "/apex/com.android.conscrypt/cacerts/\$CA_FILE" ] && return 0

  TEMP_DIR=/data/local/tmp/starpoint-cacerts
  if ! grep -q " \$TEMP_DIR " /proc/mounts 2>/dev/null; then
    rm -rf "\$TEMP_DIR"
    mkdir -p -m 700 "\$TEMP_DIR"
    mount -t tmpfs tmpfs "\$TEMP_DIR"
    cp -f /apex/com.android.conscrypt/cacerts/* "\$TEMP_DIR/" 2>/dev/null || true
    cp -f "\$SRC"/* "\$TEMP_DIR/"
    chown -R 0:0 "\$TEMP_DIR"
    chmod 755 "\$TEMP_DIR"
    chmod 644 "\$TEMP_DIR"/*
    if [ "\$(getenforce 2>/dev/null)" = "Enforcing" ]; then
      ctx=\$(ls -Zd /apex/com.android.conscrypt/cacerts 2>/dev/null | awk '{print \$1}')
      [ -n "\$ctx" ] && [ "\$ctx" != "?" ] && chcon -R "\$ctx" "\$TEMP_DIR" 2>/dev/null || chcon -R u:object_r:system_file:s0 "\$TEMP_DIR" 2>/dev/null || true
    fi
  fi

  mount -o bind "\$TEMP_DIR" /apex/com.android.conscrypt/cacerts 2>/dev/null || true
  for proc_name in netd zygote zygote64; do
    for pid in \$(pidof "\$proc_name" 2>/dev/null); do
      nsenter --mount="/proc/\$pid/ns/mnt" -- sh -c "[ -f /apex/com.android.conscrypt/cacerts/\$CA_FILE ] || mount -o bind \$TEMP_DIR /apex/com.android.conscrypt/cacerts" 2>/dev/null || true
    done
  done
}
EOF

cat > "${MAGISK_BUILD}/post-fs-data.sh" <<'EOF'
#!/system/bin/sh
MODDIR=${0%/*}
chmod 644 "$MODDIR/system/etc/security/cacerts"/* 2>/dev/null || true
chown 0:0 "$MODDIR/system/etc/security/cacerts"/* 2>/dev/null || true
. "$MODDIR/common_ca.sh"
inject_conscrypt "$MODDIR"
EOF

cat > "${MAGISK_BUILD}/service.sh" <<'EOF'
#!/system/bin/sh
MODDIR=${0%/*}
. "$MODDIR/common_ca.sh"
# Re-apply once boot finishes in case apexd mounted Conscrypt after post-fs-data,
# and propagate into netd (Private DNS) and zygote namespaces.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  [ -d /apex/com.android.conscrypt/cacerts ] && break
  sleep 1
done
inject_conscrypt "$MODDIR"
EOF
chmod 755 "${MAGISK_BUILD}/common_ca.sh" "${MAGISK_BUILD}/post-fs-data.sh" "${MAGISK_BUILD}/service.sh"

# Index page for easy download on the S20 Ultra browser (no private keys are ever in PUBLIC_DIR).
cat > "${PUBLIC_DIR}/index.html" <<EOF
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Starpoint Local CA</title></head>
<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5">
<h1>Starpoint Local Root CA</h1>
<p>Android Private DNS hostname: <code>${DOT_HOSTNAME}</code></p>
<p>CA hash filename: <code>${CA_HASH}.0</code></p>
<ul>
  <li><a href="starpoint-ca-magisk.zip">Download Magisk Module (starpoint-ca-magisk.zip)</a></li>
  <li><a href="starpoint-root-ca.crt">Download Root CA Certificate (starpoint-root-ca.crt)</a></li>
  <li><a href="${CA_HASH}.0">Download System CA Hash File (${CA_HASH}.0)</a></li>
</ul>
</body>
</html>
EOF
chmod 644 "${PUBLIC_DIR}/index.html"

python3 - "$MAGISK_BUILD" "${PUBLIC_DIR}/starpoint-ca-magisk.zip" <<'PY'
import os, sys, zipfile
src_dir, out_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs.sort()
        files.sort()
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, src_dir)
            info = zipfile.ZipInfo(rel)
            mode = 0o755 if f.endswith(".sh") else 0o644
            info.external_attr = (0o100000 | mode) << 16
            with open(full, "rb") as fh:
                zf.writestr(info, fh.read())
PY
chmod 644 "${PUBLIC_DIR}/starpoint-ca-magisk.zip"

echo "Done!"
echo "  Root CA:        ${CA_CRT}"
echo "  Android hash:   ${PUBLIC_DIR}/${CA_HASH}.0"
echo "  Magisk module:  ${PUBLIC_DIR}/starpoint-ca-magisk.zip"
echo "  DoT cert:       ${DOT_DIR}/dot.crt"
echo "  Nginx cert:     ${NGINX_DIR}/server.crt"
