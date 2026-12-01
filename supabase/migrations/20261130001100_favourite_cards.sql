-- =============================================================================
-- Dwello · 1100 favourites drawer cards (S03)
-- listings RLS only exposes PUBLISHED/RENTED rows to tenants, so a favourite whose
-- listing went INACTIVE rendered as an empty card. This returns card-level fields
-- (no address, no contact, no owner/broker ids) for the caller's own favourites only,
-- so "No longer available" cards keep their photo and title. Drafts are never shown.
-- =============================================================================

create or replace function public.my_favourites()
returns table (listing_id uuid, archived boolean, created_at timestamptz,
               title text, display_type text, rent_monthly int, bhk int, area_sqft int,
               furnishing public.furnishing, property_type public.property_type,
               status public.listing_status, locality text, city text, cover_path text)
language sql stable security definer set search_path = public as $$
  select f.listing_id, f.archived, f.created_at,
         l.title, l.display_type, l.rent_monthly, l.bhk, l.area_sqft, l.furnishing, l.property_type,
         l.status, l.locality, l.city,
         (select m.storage_path from public.listing_media m
           where m.listing_id = l.id and m.media_type = 'PHOTO' and m.scope = 'PROPERTY'
           order by m.sort_order limit 1)
    from public.favourites f
    join public.listings l on l.id = f.listing_id and l.status <> 'DRAFT'
   where f.user_id = auth.uid()
   order by f.created_at desc
$$;

revoke all on function public.my_favourites() from public, anon;
grant execute on function public.my_favourites() to authenticated;
