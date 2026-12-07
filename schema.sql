-- نفّذ هذا الملف في Supabase SQL Editor بعد إنشاء المشروع.
-- ملاحظة: لا تضع service_role key في ملفات الواجهة أو ترسله لأي شخص.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  student_number text unique,
  study_year text,
  role text not null default 'student' check (role in ('student','coordinator')),
  created_at timestamptz not null default now()
);

create table if not exists public.submissions (
  id bigint generated always as identity primary key,
  student_id uuid not null references public.profiles(id) on delete cascade,
  assignment_path text,
  notebook_path text not null,
  status text not null default 'submitted' check (status in ('submitted','reviewed')),
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.submissions enable row level security;

-- ينشئ ملف الطالب تلقائيًا بعد التسجيل. لا يسمح للطالب بتحديد دوره بنفسه.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, student_number, study_year, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name','طالب'),
    new.raw_user_meta_data ->> 'student_number',
    new.raw_user_meta_data ->> 'study_year',
    'student'
  );
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- دالة آمنة لتحديد المنسق وتجنب الاستعلام الدائري داخل سياسات profiles.
create or replace function public.is_coordinator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'coordinator'
  );
$$;

-- الطالب يقرأ ملفه فقط، والمنسق يقرأ كل الملفات.
create policy "read own profile or coordinator"
on public.profiles for select to authenticated
using (id = auth.uid() or public.is_coordinator());

-- لا يستطيع الطالب تعديل دوره أو بيانات طالب آخر.
create policy "student can update own basic profile"
on public.profiles for update to authenticated
using (id = auth.uid() and role = 'student')
with check (id = auth.uid() and role = 'student');

create policy "student inserts own submission"
on public.submissions for insert to authenticated
with check (student_id = auth.uid());

create policy "student reads own submissions or coordinator reads all"
on public.submissions for select to authenticated
using (student_id = auth.uid() or exists (
  select 1 from public.profiles p where p.id = auth.uid() and p.role = 'coordinator'
));

create policy "coordinator updates submission status"
on public.submissions for update to authenticated
using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'coordinator'))
with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'coordinator'));

-- إنشاء bucket خاص. اجعله Private.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('student-submissions','student-submissions',false,20971520,
  array['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/jpeg','image/png'])
on conflict (id) do update set public = false, file_size_limit = 20971520;

-- الملفات محفوظة داخل مجلد باسم UUID المستخدم.
create policy "students upload into own folder"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'student-submissions'
  and (storage.foldername(name))[1] = auth.uid()::text
);

create policy "students read own files and coordinator reads all"
on storage.objects for select to authenticated
using (
  bucket_id = 'student-submissions'
  and (
    (storage.foldername(name))[1] = auth.uid()::text
    or public.is_coordinator()
  )
);

-- بعد إنشاء حساب المنسق من لوحة Auth، نفّذ الأمر التالي مع UUID الحقيقي للحساب:
-- update public.profiles set role = 'coordinator' where id = 'UUID-OF-COORDINATOR';
