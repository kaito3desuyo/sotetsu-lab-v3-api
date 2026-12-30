-- 消えた列車だけを戻す。今ある列車は上書きしない（違いは最後に一覧で出す）。
-- 手順は docs/restore-from-backup.md。CSV の置き場 /tmp/r/ は先に作る
-- 既定では最後に取り消す。中身を見てから -v commit=1 を付けて流すと確定する。
\set ON_ERROR_STOP on
\if :{?commit}
\else
\set commit 0
\endif
begin;
create temp table b_blocks (like trip_blocks) on commit drop;
create temp table b_trips (like trips) on commit drop;
create temp table b_times (like times) on commit drop;
create temp table b_tols (like trip_operation_lists) on commit drop;
\copy b_blocks from '/tmp/r/blocks.csv' csv header
\copy b_trips from '/tmp/r/trips.csv' csv header
\copy b_times from '/tmp/r/times.csv' csv header
\copy b_tols from '/tmp/r/tols.csv' csv header
create temp table missing on commit drop as select b.id from b_trips b where not exists (select 1 from trips t where t.id = b.id);

\echo '--- 消えていた列車'
select count(*) from missing;
\echo '--- 運用が無くなっていて戻せない行（0 でなければ、先に運用を戻す）'
select count(*) from b_tols b join missing m on m.id = b.trip_id where not exists (select 1 from operations o where o.id = b.operation_id);

insert into trip_blocks select * from b_blocks b where id in (select trip_block_id from b_trips join missing using (id)) on conflict (id) do nothing;
insert into trips select b.* from b_trips b join missing using (id);
insert into times select b.* from b_times b join missing m on m.id = b.trip_id;
-- 次の運用は相手の行が先に要るので、空で入れてから埋める
insert into trip_operation_lists select (jsonb_populate_record(null::trip_operation_lists, to_jsonb(b) - 'next_trip_operation_list_id')).* from b_tols b join missing m on m.id = b.trip_id;
-- 相手が消えたせいで空になった、残っている列車の「次の運用」もここで埋まる
update trip_operation_lists l set next_trip_operation_list_id = b.next_trip_operation_list_id
from b_tols b
where b.id = l.id and l.next_trip_operation_list_id is null and b.next_trip_operation_list_id is not null
  and (l.trip_id in (select id from missing) or exists (select 1 from b_tols n join missing m on m.id = n.trip_id where n.id = b.next_trip_operation_list_id))
  and exists (select 1 from trip_operation_lists n where n.id = b.next_trip_operation_list_id);

\echo '--- まだ残る違い（後から直したのか、壊れたのかは人が見て決める）'
select t.trip_number, t.id, (t is distinct from b) as trip_differs,
  (select count(*) from b_times x full join (select * from times where trip_id = t.id) y on x.id = y.id where coalesce(x.trip_id, y.trip_id) = t.id and x is distinct from y) as times_differ,
  (select count(*) from b_tols x full join (select * from trip_operation_lists where trip_id = t.id) y on x.id = y.id where coalesce(x.trip_id, y.trip_id) = t.id and x is distinct from y) as ops_differ
from trips t join b_trips b on b.id = t.id
where t is distinct from b
   or exists (select 1 from times y left join b_times x on x.id = y.id where y.trip_id = t.id and x is distinct from y)
   or exists (select 1 from b_times x left join times y on x.id = y.id where x.trip_id = t.id and y.id is null)
   or exists (select 1 from trip_operation_lists y left join b_tols x on x.id = y.id where y.trip_id = t.id and x is distinct from y)
order by 1;
\if :commit
commit;
\echo '=== 確定した'
\else
rollback;
\echo '=== 試しに流しただけ。何も変えていない'
\endif
