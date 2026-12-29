USE `focus_memo_prod_20261010`;

-- 置顶、今日待办标记与稍后提醒时间；字段可空，旧客户端不发送时服务端保留原值。
ALTER TABLE memos
  ADD COLUMN pinned TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN today_on DATE NULL,
  ADD COLUMN remind_at DATETIME(3) NULL;
