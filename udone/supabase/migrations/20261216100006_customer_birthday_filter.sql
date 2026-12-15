-- 客户生日筛选：把「每年重复的生日」压成可索引的月日整数。
--
-- 为什么需要生成列：列表筛选走 PostgREST 的列过滤，只能比较列值，
-- 不能筛 to_char(birthday, 'MM-DD') 这类表达式；而生日是每年重复的，
-- 「本月生日 / 30 天内生日」必须按（月，日）比较，不能用 date 区间表达跨年窗口。
-- 月 * 100 + 日的整数同时满足两件事：单值可比较、跨年窗口能拆成两段整数区间。
--
-- 空生日 → 生成列为 NULL，任何区间都不命中（符合预期：没有生日就无判断依据）。

alter table public.customers
  add column if not exists birthday_month_day integer
  generated always as (((extract(month from birthday) * 100) + extract(day from birthday))::integer) stored;

comment on column public.customers.birthday_month_day is
  '生日月日（月*100+日）生成列，供「本月生日 / 30 天内生日」筛选；生日为空时为 NULL。';

create index if not exists customers_org_birthday_md_idx
  on public.customers (organization_id, birthday_month_day);
