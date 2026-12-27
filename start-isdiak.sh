#!/bin/sh
# Starts nopCommerce with the database that IsDiak Cloud gives in DATABASE_URL.
# The disk of the container is temporary, so the settings come from the environment at every start.
# First start, empty database: the store installs itself. Its administrator is NOP_ADMIN_EMAIL, with
# NOP_ADMIN_PASSWORD; without that secret, a random password is made and never shown.
set -eu
cd /app

if [ -z "${DATABASE_URL:-}" ]; then
  echo "DATABASE_URL is missing: create the site with a PostgreSQL database." >&2
  exec dotnet Nop.Web.dll
fi

field() { psql "$DATABASE_URL" -Atc "$1"; }
until psql "$DATABASE_URL" -Atc "select 1" >/dev/null 2>&1; do echo "waiting for the database"; sleep 3; done

# postgresql://user:password@host:port/name?options, with percent-encoded parts
decode() { printf '%b' "$(printf '%s' "$1" | sed 's/\\/\\\\/g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\0\1/g' | awk 'BEGIN { hex = "0123456789abcdef" } { while (match($0, /\\0[0-9A-Fa-f][0-9A-Fa-f]/)) { code = (index(hex, tolower(substr($0, RSTART + 2, 1))) - 1) * 16 + index(hex, tolower(substr($0, RSTART + 3, 1))) - 1; $0 = substr($0, 1, RSTART - 1) sprintf("\001%03o", code) substr($0, RSTART + 4) } gsub(/\001/, "\\0"); print }')"; }
rest=${DATABASE_URL#*://}; login=${rest%%@*}; place=${rest#*@}; place=${place%%\?*}
address=${place%%/*}; name=${place#*/}; host=${address%%:*}; port=${address##*:}; [ "$port" = "$address" ] && port=5432
connection="Host=$host;Port=$port;Database=$(decode "$name");Username=$(decode "${login%%:*}");Password=$(decode "${login#*:}")"

installed() { [ "$(field "select to_regclass('public.\"Store\"') is not null")" = t ] && [ "$(field 'select count(*) > 0 from "Store"')" = t ]; }

# The list of installed plugins is a file; the disk is temporary, so a copy lives in the database.
plugins=App_Data/plugins.json
keep_plugins() {
  last=
  while sleep 30; do
    [ -s "$plugins" ] || continue
    now=$(md5sum < "$plugins"); [ "$now" = "$last" ] && continue
    base64 < "$plugins" | tr -d '\n' | { read -r body || true; psql "$DATABASE_URL" -qAtv body="$body" <<'SQL'
create table if not exists isdiak_kept_file (name text primary key, body text not null);
insert into isdiak_kept_file values ('plugins.json', :'body') on conflict (name) do update set body = excluded.body;
SQL
    } && last=$now
  done
}
restore_plugins() {
  [ "$(field "select to_regclass('public.isdiak_kept_file') is not null")" = t ] || return 0
  field "select body from isdiak_kept_file where name = 'plugins.json'" | base64 -d > "$plugins"
}

if installed; then
  echo "store found in the database"
  restore_plugins
  keep_plugins &
  export ConnectionStrings__ConnectionString="$connection" ConnectionStrings__DataProvider=postgresql
  exec dotnet Nop.Web.dll
fi

echo "empty database: installing the store"
# The installer only adds these to a database that it creates itself.
psql "$DATABASE_URL" -qAtc "create extension if not exists citext" -c "create extension if not exists pgcrypto"
export InstallationConfig__InstallRegionalResources=false
dotnet Nop.Web.dll &
app=$!
trap 'kill -TERM $app; wait $app' TERM INT
work=$(mktemp -d)
until curl -fsS -c "$work/cookies" -o "$work/form.html" http://127.0.0.1:8080/install; do kill -0 $app || exit 1; sleep 2; done
token=$(sed -n 's/.*name="__RequestVerificationToken"[^>]*value="\([^"]*\)".*/\1/p' "$work/form.html" | head -n 1)
password=${NOP_ADMIN_PASSWORD:-$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')}
curl -sS -b "$work/cookies" -o "$work/answer.html" --max-time 900 http://127.0.0.1:8080/install \
  --data-urlencode "__RequestVerificationToken=$token" \
  --data-urlencode "AdminEmail=${NOP_ADMIN_EMAIL:-admin@example.com}" \
  --data-urlencode "AdminPassword=$password" --data-urlencode "ConfirmPassword=$password" \
  --data-urlencode "DataProvider=PostgreSQL" --data-urlencode "ConnectionStringRaw=true" \
  --data-urlencode "ConnectionString=$connection" --data-urlencode "CreateDatabaseIfNotExists=false" \
  --data-urlencode "InstallSampleData=${NOP_SAMPLE_DATA:-true}" --data-urlencode "SubscribeNewsletters=false" \
  --data-urlencode "Country=en-US" || true
grep -A3 "validation-summary" "$work/answer.html" || true
rm -rf "$work"
kill -TERM $app 2>/dev/null || true
wait $app || true
trap - TERM INT
installed || { echo "the installation did not finish" >&2; exit 1; }
echo "store installed"
keep_plugins &
export ConnectionStrings__ConnectionString="$connection" ConnectionStrings__DataProvider=postgresql
exec dotnet Nop.Web.dll
