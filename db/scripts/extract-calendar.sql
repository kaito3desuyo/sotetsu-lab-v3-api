-- 戻したバックアップから、1 つのダイヤの行を CSV に取り出す。使い方: psql -v cal=<calendar_id> -f extract-calendar.sql
-- 手順は docs/restore-from-backup.md。CSV の置き場 /tmp/r/ は先に作る
\set ON_ERROR_STOP on
create temp view v_trips as select * from trips where calendar_id = :'cal';
create temp view v_times as select t.* from times t join v_trips v on v.id = t.trip_id;
create temp view v_tols as select l.* from trip_operation_lists l join v_trips v on v.id = l.trip_id;
create temp view v_blocks as select * from trip_blocks where id in (select trip_block_id from v_trips);
\copy (select * from v_blocks) to '/tmp/r/blocks.csv' csv header
\copy (select * from v_trips) to '/tmp/r/trips.csv' csv header
\copy (select * from v_times) to '/tmp/r/times.csv' csv header
\copy (select * from v_tols) to '/tmp/r/tols.csv' csv header
