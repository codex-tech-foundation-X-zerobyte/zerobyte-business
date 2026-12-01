#!/bin/bash
# usage: runattack.sh fixed|orig   -> output in /tmp/e2e/attack_<variant>.txt
V=${1:-fixed}; OUT=/tmp/e2e/attack_$V.txt
export PATH=/usr/lib/postgresql/16/bin:$PATH
pkill -f "deno run"; pkill -f gateway.cjs; pkill -f "postgrest pgrst"; pkill -f "e2e.cjs"; pkill -f "servers.cjs"; sleep 2
[ -d /tmp/orig/zerobyte-business ] || { mkdir -p /tmp/orig && unzip -q -o /mnt/user-data/uploads/zerobyte-business-v15.zip -d /tmp/orig; }
pg_isready -q -h /tmp/pg -p 5433 || { su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pg/data -o '-p 5433 -k /tmp/pg' -l /tmp/pg/pg.log start" >/dev/null 2>&1; sleep 3; }
if [ $V = fixed ]; then TPL=zb_new; FN=/home/claude/work/zerobyte-business/supabase/functions; else TPL=zb_base; FN=/tmp/orig/zerobyte-business/supabase/functions; fi
P="psql -h /tmp/pg -p 5433 -U postgres -X -q"
$P -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='zbe'" >/dev/null
$P -c "drop database if exists zbe" -c "create database zbe template $TPL" 2>&1 | grep -v NOTICE
$P -d zbe -c "grant anon, authenticated, service_role to authenticator; grant usage on schema public to authenticator;" 2>&1 | grep -v NOTICE
$P -d zbe -f /tmp/e2e/authfix.sql 2>&1 | grep -v NOTICE
cd /tmp/e2e; ./postgrest pgrst.conf > pgrst.log 2>&1 &
sleep 3
node gateway.cjs > gateway.log 2>&1 &
ANON=$(node mk.cjs '{"role":"anon"}'); SVC=$(node mk.cjs '{"role":"service_role"}')
mkdir -p /tmp/e2e/denologs
i=0; for n in deactivate-worker resolve-worker-login provision-promoter-access provision-worker reset-worker-password manage-platform-user generate-user-recovery-link list-platform-users get-platform-records list-platform-audit; do
  port=$((8811+i)); i=$((i+1))
  SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_ANON_KEY=$ANON SUPABASE_SERVICE_ROLE_KEY=$SVC SITE_URL=https://zerobyte-business.vercel.app PORT=$port timeout 900 /usr/local/bin/deno run --node-modules-dir=none --allow-net --allow-env --import-map=/tmp/e2e/pay/import_map.json $FN/$n/index.ts > /tmp/e2e/denologs/$n.log 2>&1 &
done
for k in $(seq 1 120); do ok=1; for p in 3000 54321 8811 8812 8813 8814 8815 8816 8817 8818 8819 8820; do curl -s -m 1 -o /dev/null http://127.0.0.1:$p/ || ok=0; done; [ $ok = 1 ] && break; sleep 1; done
echo "services ready after ${k}s (ok=$ok)" > $OUT
node attack.cjs $V >> $OUT 2>&1
echo "DONE" >> $OUT
