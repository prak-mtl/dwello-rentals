-- =============================================================================
-- Dwello · 0800 storage buckets
-- listing-media: public read (published listing media), creators upload into
--   {listing_id}/... while the listing is a DRAFT they own.
-- chat-attachments: private, participants only ({thread_id}/...).
-- avatars: public read, owner writes {user_id}/...
-- =============================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('listing-media', 'listing-media', true, 209715200,
     array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm']),
  ('chat-attachments', 'chat-attachments', false, 10485760, array['image/jpeg','image/png','image/webp','application/pdf']),
  ('avatars', 'avatars', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy "listing media public read" on storage.objects for select
  using (bucket_id = 'listing-media');
create policy "creator uploads draft media" on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-media'
              and public.is_draft_creator(((storage.foldername(name))[1])::uuid));
create policy "creator deletes draft media" on storage.objects for delete to authenticated
  using (bucket_id = 'listing-media'
         and public.is_draft_creator(((storage.foldername(name))[1])::uuid));

create policy "chat attachments participants read" on storage.objects for select to authenticated
  using (bucket_id = 'chat-attachments'
         and public.is_thread_participant(((storage.foldername(name))[1])::uuid));
create policy "chat attachments participants write" on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-attachments'
              and public.is_thread_participant(((storage.foldername(name))[1])::uuid));

create policy "avatars public read" on storage.objects for select using (bucket_id = 'avatars');
create policy "avatars self write" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "avatars self update" on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
