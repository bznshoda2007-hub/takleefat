-- Mahmoud Rapea — فحص العلاقات الفعلية بين submissions و profiles
-- نفّذه في Supabase SQL Editor. لا يغيّر أي بيانات (قراءة فقط).
select
  con.conname                                   as constraint_name,
  con.conrelid::regclass                         as from_table,
  (select string_agg(a.attname, ', ')
     from pg_attribute a
    where a.attrelid = con.conrelid and a.attnum = any(con.conkey)) as from_column,
  con.confrelid::regclass                        as to_table
from pg_constraint con
where con.contype = 'f'
  and con.conrelid = 'public.submissions'::regclass
  and con.confrelid = 'public.profiles'::regclass;
-- المتوقع: صفّان — أحدهما from_column = student_id (صاحب التسليم)
-- والآخر from_column = reviewed_by (المراجع). الكود يستخدم: profiles!student_id(...)
