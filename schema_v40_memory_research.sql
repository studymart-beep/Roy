-- Roy's Digital Library — v4.0 memory + market intelligence foundations
-- Additive / safe to rerun where possible.

-- 1) Extend library_items item_type to include "memory" and "report"
alter table public.library_items drop constraint if exists library_items_item_type_check;
alter table public.library_items
  add constraint library_items_item_type_check check (item_type in (
    'prompt','research','strategy','idea','note','resource','template','experiment','product_asset',
    'spreadsheet','document','presentation','memory','report'
  ));

-- 2) Knowledge version history (snapshot before/after updates)
create table if not exists public.knowledge_versions (
  id            text primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  item_id       text not null,
  item_kind     text not null default 'library_item', -- prompt | library_item
  version_no    integer not null default 1,
  title         text not null default '',
  content       text not null default '',
  tags          text[] default '{}',
  notes         text default '',
  metadata      jsonb default '{}'::jsonb,
  source_url    text default '',
  change_type   text not null default 'update', -- create | update | restore | consolidate | import
  created_at    bigint not null
);
create index if not exists knowledge_versions_user_idx on public.knowledge_versions(user_id);
create index if not exists knowledge_versions_item_idx on public.knowledge_versions(user_id, item_id);
create index if not exists knowledge_versions_created_idx on public.knowledge_versions(user_id, created_at desc);

alter table public.knowledge_versions enable row level security;
drop policy if exists "Users can view own knowledge_versions" on public.knowledge_versions;
create policy "Users can view own knowledge_versions" on public.knowledge_versions for select using (auth.uid() = user_id);
drop policy if exists "Users can insert own knowledge_versions" on public.knowledge_versions;
create policy "Users can insert own knowledge_versions" on public.knowledge_versions for insert with check (auth.uid() = user_id);
drop policy if exists "Users can update own knowledge_versions" on public.knowledge_versions;
create policy "Users can update own knowledge_versions" on public.knowledge_versions for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Users can delete own knowledge_versions" on public.knowledge_versions;
create policy "Users can delete own knowledge_versions" on public.knowledge_versions for delete using (auth.uid() = user_id);

-- 3) Research jobs (market intelligence workflows)
create table if not exists public.research_jobs (
  id            text primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  query         text not null,
  scope         text not null default 'market', -- market | competitor | product | customer | trend
  depth         text not null default 'deep',   -- quick | standard | deep
  status        text not null default 'pending', -- pending | running | completed | failed | needs_approval
  sources       jsonb default '[]'::jsonb,
  config        jsonb default '{}'::jsonb,
  result_summary text default '',
  report_item_id text,
  error         text default '',
  created_at    bigint not null,
  updated_at    bigint not null,
  completed_at  bigint
);
create index if not exists research_jobs_user_idx on public.research_jobs(user_id);
create index if not exists research_jobs_status_idx on public.research_jobs(user_id, status);
create index if not exists research_jobs_updated_idx on public.research_jobs(user_id, updated_at desc);

alter table public.research_jobs enable row level security;
drop policy if exists "Users can view own research_jobs" on public.research_jobs;
create policy "Users can view own research_jobs" on public.research_jobs for select using (auth.uid() = user_id);
drop policy if exists "Users can insert own research_jobs" on public.research_jobs;
create policy "Users can insert own research_jobs" on public.research_jobs for insert with check (auth.uid() = user_id);
drop policy if exists "Users can update own research_jobs" on public.research_jobs;
create policy "Users can update own research_jobs" on public.research_jobs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Users can delete own research_jobs" on public.research_jobs;
create policy "Users can delete own research_jobs" on public.research_jobs for delete using (auth.uid() = user_id);

-- 4) Research evidence (collected raw/public evidence; saved with approval gate in app logic)
create table if not exists public.research_evidence (
  id            text primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  job_id        text references public.research_jobs(id) on delete cascade,
  source_type   text not null default 'web', -- web | marketplace | social | manual | api
  source_name   text default '',
  source_url    text default '',
  query         text default '',
  title         text default '',
  excerpt       text default '',
  content       text default '',
  evidence_type text default 'observation', -- observation | quote | metric | listing | review | trend | claim
  confidence    text default 'medium', -- low | medium | high
  metadata      jsonb default '{}'::jsonb,
  collected_at  bigint not null,
  created_at    bigint not null,
  updated_at    bigint not null,
  deleted_at    bigint
);
create index if not exists research_evidence_user_idx on public.research_evidence(user_id);
create index if not exists research_evidence_job_idx on public.research_evidence(user_id, job_id);
create index if not exists research_evidence_updated_idx on public.research_evidence(user_id, updated_at desc);

alter table public.research_evidence enable row level security;
drop policy if exists "Users can view own research_evidence" on public.research_evidence;
create policy "Users can view own research_evidence" on public.research_evidence for select using (auth.uid() = user_id);
drop policy if exists "Users can insert own research_evidence" on public.research_evidence;
create policy "Users can insert own research_evidence" on public.research_evidence for insert with check (auth.uid() = user_id);
drop policy if exists "Users can update own research_evidence" on public.research_evidence;
create policy "Users can update own research_evidence" on public.research_evidence for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Users can delete own research_evidence" on public.research_evidence;
create policy "Users can delete own research_evidence" on public.research_evidence for delete using (auth.uid() = user_id);

comment on table public.knowledge_versions is 'Append-only version snapshots for library items/prompts. Used for history and restore.';
comment on table public.research_jobs is 'Market intelligence job records. Reports are stored as library_items (type research/report).';
comment on table public.research_evidence is 'Evidence collected during research. Raw/bulk evidence should be saved only with explicit approval.';
