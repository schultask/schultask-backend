#!/bin/sh
# Runs a command against throwaway containers. Never point this at a database you care about.
export DATABASE_URL=${DATABASE_URL:-postgresql://fix:fix@127.0.0.1:55440/fix}
export REDIS_URL=${REDIS_URL:-redis://127.0.0.1:56390}
export JWT_SECRET=e2e-secret-e2e-secret-e2e-secret
export MINIO_ENDPOINT=127.0.0.1 MINIO_PORT=${MINIO_PORT:-59040} MINIO_USE_SSL=false
export MINIO_ACCESS_KEY=fixfixfix MINIO_SECRET_KEY=fixfixfix MINIO_BUCKET=e2e
exec "$@"
