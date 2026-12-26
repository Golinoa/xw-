-- 客户类型：同业 / 直客。
--
-- ## 客户确认稿怎么要求
--
-- §一（四）表 5：
--   - 「客户管理」= 同业（B 端）：销售下单前必须先建同业信息档案；
--   - 「运营客源管理」= 直客（C 端）：销售下单前必须先建客户信息档案。
--   两类档案的必填项都是客户名称、电话、渠道；同一个客户可被多个销售共用。
--
-- 现在 `customers` 没有任何「类型」字段——没法区分同业与直客。
--
-- ## 为什么做成列而不是用 customer_tags
--
-- 标签是可改可删的自由数据，**不能拿来驱动价格、账期、发票与统计口径**：
-- 报表要按渠道拆时，标签改一次名报表就断。类型是业务分流的硬依据
-- （例如同业可能月结、直客现结），必须是列。
--
-- ## 为什么是 `customer_kind` 而不是直接叫 `type`
--
-- `type` 太泛（客户表已有 id_type 这种 `xxx_type` 命名）。`kind` 与
-- 20261203000006 里 supplier 的 `type` 区分开，读起来不混淆。
--
-- ## 取值
--
-- `peer`（同业）/ `retail`（直客）。
-- 既有客户一律默认回填 `retail`（直客）——绝大多数历史客户是直客；
-- 同业可以后台逐条改成 peer。
--
-- 为什么不用 `agency` 这个词：客户确认稿的中文是「同业」，英文对应用
-- 「peer」（同行）而不是 agency（代理），后者会让读代码的人以为客户是代理。
ALTER TABLE public.customers
ADD COLUMN IF NOT EXISTS customer_kind text NOT NULL DEFAULT 'retail' CHECK (customer_kind IN ('peer', 'retail'));


COMMENT ON COLUMN public.customers.customer_kind IS '客户类型：peer=同业（B 端，机构结算）、retail=直客（C 端，个人结算）。默认 retail 以兼容存量。';


-- customers 对 authenticated 是**列级授权**（见 20261029000001 的 GRANT 清单）：
-- 新列不在清单里 → 建单 / 改单直接 permission denied。与其它新增列的授权同口径。
GRANT insert (customer_kind) ON public.customers TO authenticated;


GRANT
UPDATE (customer_kind) ON public.customers TO authenticated;


-- 按类型筛选（客户列表要分「客户管理」与「运营客源管理」两个入口）。
CREATE INDEX IF NOT EXISTS customers_organization_kind_idx ON public.customers (organization_id, customer_kind)
WHERE
  deleted_at IS NULL;