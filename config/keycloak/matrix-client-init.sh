#!/bin/sh
# Creates the OpenID Connect client of the Matrix homeserver in the openCloud realm.
# An existing client is left as it is, so changes made in the Keycloak admin console stay.
set -eu

kcadm=/opt/keycloak/bin/kcadm.sh
realm=openCloud

echo "Waiting for the ${realm} realm at ${KEYCLOAK_URL}"
until "$kcadm" config credentials --server "$KEYCLOAK_URL" --realm master \
  --user "$KEYCLOAK_ADMIN" --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null 2>&1 &&
  "$kcadm" get "realms/${realm}" --fields realm >/dev/null 2>&1; do
  sleep 5
done

existing=$("$kcadm" get clients -r "$realm" -q "clientId=${MATRIX_OIDC_CLIENT_ID}" --fields id --format csv --noquotes)
if [ -n "$existing" ]; then
  echo "Client ${MATRIX_OIDC_CLIENT_ID} already exists, nothing to do"
  exit 0
fi

"$kcadm" create clients -r "$realm" \
  -s "clientId=${MATRIX_OIDC_CLIENT_ID}" \
  -s "name=Matrix homeserver" \
  -s enabled=true \
  -s protocol=openid-connect \
  -s publicClient=false \
  -s "secret=${MATRIX_OIDC_CLIENT_SECRET}" \
  -s standardFlowEnabled=true \
  -s implicitFlowEnabled=false \
  -s directAccessGrantsEnabled=false \
  -s serviceAccountsEnabled=false \
  -s "rootUrl=${MATRIX_URL}" \
  -s "redirectUris=[\"${MATRIX_URL}/_tuwunel/sso/callback/${MATRIX_OIDC_CLIENT_ID}\"]" \
  -s "webOrigins=[\"${MATRIX_URL}\"]"
echo "Created client ${MATRIX_OIDC_CLIENT_ID}"
