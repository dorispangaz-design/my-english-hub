-- My English Hub: per-user learning notes and assessment sessions.
-- Run in a new Supabase project using SQL Editor, or apply as a managed migration.
-- Public-schema tables use strict row level security (RLS).

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.learning_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('note', 'vocabulary')),
  title text not null check (char_length(trim(title)) > 0 and char_length(title) <= 180),
  category text not null default 'Other',
  content_en text not null default '',
  content_zh text not null default '',
  ipa_uk text not null default '',
  part_of_speech text not null default '',
  examples text not null default '',
  mistakes text not null default '',
  tags text[] not null default '{}',
  mastery_status text not null default 'Learning'
    check (mastery_status in ('Not Started', 'Learning', 'Needs Review', 'Mastered')),
  attempt_history jsonb not null default '[]'::jsonb
    check (jsonb_typeof(attempt_history) = 'array'),
  next_review_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists learning_items_owner_created_idx
  on public.learning_items(user_id, created_at desc);
create index if not exists learning_items_owner_category_idx
  on public.learning_items(user_id, category);
create index if not exists learning_items_owner_review_idx
  on public.learning_items(user_id, next_review_at);

create table if not exists public.exam_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  mode text not null check (mode in ('exam', 'practice')),
  score integer not null check (score between 0 and 100),
  correct integer not null check (correct >= 0),
  total integer not null check (total > 0 and correct <= total),
  self_graded integer not null default 0 check (self_graded >= 0 and self_graded <= total),
  answers jsonb not null default '[]'::jsonb
    check (jsonb_typeof(answers) = 'array'),
  created_at timestamptz not null default now()
);
create index if not exists exam_sessions_owner_created_idx
  on public.exam_sessions(user_id, created_at desc);

alter table public.learning_items enable row level security;
alter table public.exam_sessions enable row level security;

-- The authenticated role may use the Data API; RLS scopes every record by owner.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.learning_items to authenticated;
grant select, insert, update, delete on public.exam_sessions to authenticated;
revoke all on public.learning_items from anon;
revoke all on public.exam_sessions from anon;

create policy "learning items readable by owner" on public.learning_items
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "learning items insertable by owner" on public.learning_items
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "learning items editable by owner" on public.learning_items
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "learning items deletable by owner" on public.learning_items
  for delete to authenticated using ((select auth.uid()) = user_id);

create policy "exam sessions readable by owner" on public.exam_sessions
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "exam sessions insertable by owner" on public.exam_sessions
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "exam sessions editable by owner" on public.exam_sessions
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "exam sessions deletable by owner" on public.exam_sessions
  for delete to authenticated using ((select auth.uid()) = user_id);

alter table public.learning_items
 add column if not exists question_bank jsonb not null default '[]'::jsonb check(jsonb_typeof(question_bank)='array'),
 add column if not exists ipa_us text not null default '',
 add column if not exists variants text not null default '',
 add column if not exists collocations text not null default '';

create or replace function public.save_learning_session(p_session jsonb,p_updates jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare u jsonb; changed integer;
begin
 if auth.uid() is null then raise exception 'Authentication required'; end if;
 if exists(select 1 from public.exam_sessions where id=(p_session->>'id')::uuid and user_id=auth.uid()) then return; end if;
 insert into public.exam_sessions(id,user_id,mode,score,correct,total,self_graded,answers,created_at)
 values((p_session->>'id')::uuid,auth.uid(),p_session->>'mode',(p_session->>'score')::integer,(p_session->>'correct')::integer,(p_session->>'total')::integer,(p_session->>'self_graded')::integer,p_session->'answers',(p_session->>'created_at')::timestamptz);
 for u in select * from jsonb_array_elements(p_updates) loop
  update public.learning_items set mastery_status=u->>'mastery_status',attempt_history=u->'attempt_history',next_review_at=(u->>'next_review_at')::timestamptz,updated_at=(u->>'updated_at')::timestamptz
  where id=(u->>'id')::uuid and user_id=auth.uid() and updated_at=(u->>'expected_updated_at')::timestamptz;
  get diagnostics changed=row_count;
  if changed<>1 then raise exception 'Learning item changed in another tab or device; refresh and retry.'; end if;
 end loop;
end $$;
revoke execute on function public.save_learning_session(jsonb,jsonb) from public,anon;
grant execute on function public.save_learning_session(jsonb,jsonb) to authenticated;
