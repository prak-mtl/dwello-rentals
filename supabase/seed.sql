-- =============================================================================
-- Dwello demo seed. All demo accounts use password: dwello-demo
-- Live scenarios are created through the real RPCs (as the acting user) so the
-- seeded state is exactly what the app would produce; history is backdated.
-- =============================================================================

-- ---------- users ------------------------------------------------------------
create or replace function pg_temp.mk_user(p_id uuid, p_email text, p_phone text, p_first text, p_last text)
returns void language plpgsql as $$
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          phone, phone_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                          created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', p_id, 'authenticated', 'authenticated', p_email,
          crypt('dwello-demo', gen_salt('bf')), now(), p_phone, now(),
          '{"provider":"email","providers":["email"]}', jsonb_build_object('first_name', p_first, 'last_name', p_last),
          now() - (random() * interval '700 days') - interval '30 days', now(), '', '', '', '')
  on conflict (id) do nothing;
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), p_id, p_id::text, jsonb_build_object('sub', p_id::text, 'email', p_email, 'email_verified', true),
          'email', now(), now(), now())
  on conflict do nothing;
  update public.profiles set first_name = p_first, last_name = p_last, phone = p_phone, phone_verified = true,
         email = p_email, email_verified = true,
         date_of_birth = date '1988-01-01' + (abs(hashtext(p_email)) % 4000),
         created_at = (select created_at from auth.users where id = p_id)
   where id = p_id;
end $$;

select pg_temp.mk_user('00000000-0000-0000-0000-0000000000a1', 'admin@dwello.in',   '+919800000001', 'Meera', 'Iyer');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000b1', 'owner1@dwello.in',  '+919800000011', 'Rahul', 'Sharma');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000b2', 'owner2@dwello.in',  '+919800000012', 'Priya', 'Nair');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000b3', 'owner3@dwello.in',  '+919800000013', 'Vikram', 'Malhotra');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000c1', 'creator1@dwello.in','+919800000021', 'Arjun', 'Rao');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000c2', 'creator2@dwello.in','+919800000022', 'Sneha', 'Kulkarni');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000c3', 'creator3@dwello.in','+919800000023', 'Imran', 'Qureshi');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000d1', 'agent1@dwello.in',  '+919800000031', 'Karthik', 'Reddy');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000d2', 'agent2@dwello.in',  '+919800000032', 'Divya', 'Menon');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000d3', 'agent3@dwello.in',  '+919800000033', 'Sanjay', 'Gupta');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000d4', 'agent4@dwello.in',  '+919800000034', 'Neha', 'Bansal');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000d5', 'agent5@dwello.in',  '+919800000035', 'Rohit', 'Yadav');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000d6', 'agent6@dwello.in',  '+919800000036', 'Pooja', 'Chauhan');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000e1', 'tenant1@dwello.in', '+919800000041', 'Ananya', 'Das');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000e2', 'tenant2@dwello.in', '+919800000042', 'Rohan', 'Mehta');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000e3', 'tenant3@dwello.in', '+919800000043', 'Kavya', 'Pillai');
select pg_temp.mk_user('00000000-0000-0000-0000-0000000000e4', 'tenant4@dwello.in', '+919800000044', 'Aditya', 'Singh');

insert into public.user_roles(user_id, role) values
  ('00000000-0000-0000-0000-0000000000a1','admin'),
  ('00000000-0000-0000-0000-0000000000b1','owner'), ('00000000-0000-0000-0000-0000000000b2','owner'),
  ('00000000-0000-0000-0000-0000000000b3','owner'),
  ('00000000-0000-0000-0000-0000000000c1','creator'), ('00000000-0000-0000-0000-0000000000c2','creator'),
  ('00000000-0000-0000-0000-0000000000c3','creator'),
  ('00000000-0000-0000-0000-0000000000d1','broker'), ('00000000-0000-0000-0000-0000000000d2','broker'),
  ('00000000-0000-0000-0000-0000000000d3','broker'), ('00000000-0000-0000-0000-0000000000d4','broker'),
  ('00000000-0000-0000-0000-0000000000d5','broker'), ('00000000-0000-0000-0000-0000000000d6','broker')
on conflict do nothing;
update public.profiles set active_mode = 'admin' where id = '00000000-0000-0000-0000-0000000000a1';
update public.profiles set active_mode = 'owner' where id::text like '%0000000000b_';
update public.profiles set active_mode = 'creator' where id::text like '%0000000000c_';
update public.profiles set active_mode = 'broker' where id::text like '%0000000000d_';

insert into public.creator_profiles(user_id, localities, availability_status, weekly_slots) values
  ('00000000-0000-0000-0000-0000000000c1', '{Koramangala,"HSR Layout"}', 'AVAILABLE', '{"mon":["10:00-18:00"],"tue":["10:00-18:00"],"wed":["10:00-18:00"],"thu":["10:00-18:00"],"fri":["10:00-18:00"]}'),
  ('00000000-0000-0000-0000-0000000000c2', '{Indiranagar,Whitefield,Koramangala}', 'AVAILABLE', '{"sat":["09:00-17:00"],"sun":["09:00-17:00"]}'),
  ('00000000-0000-0000-0000-0000000000c3', '{"Sector 42",Dwarka}', 'UNAVAILABLE', '{}');

-- six brokers, varied coverage and balances (d6 has 0 tokens → skipped by dispatch, BR-010)
insert into public.broker_profiles(user_id, localities) values
  ('00000000-0000-0000-0000-0000000000d1', '{Koramangala,"HSR Layout",Indiranagar}'),
  ('00000000-0000-0000-0000-0000000000d2', '{Koramangala,"HSR Layout",Whitefield}'),
  ('00000000-0000-0000-0000-0000000000d3', '{Indiranagar,Whitefield,Koramangala}'),
  ('00000000-0000-0000-0000-0000000000d4', '{"HSR Layout",Koramangala}'),
  ('00000000-0000-0000-0000-0000000000d5', '{"Sector 42"}'),
  ('00000000-0000-0000-0000-0000000000d6', '{Dwarka,"Sector 42"}');
insert into public.wallets(broker_id, balance) values
  ('00000000-0000-0000-0000-0000000000d1', 0), ('00000000-0000-0000-0000-0000000000d2', 0),
  ('00000000-0000-0000-0000-0000000000d3', 0), ('00000000-0000-0000-0000-0000000000d4', 0),
  ('00000000-0000-0000-0000-0000000000d5', 0), ('00000000-0000-0000-0000-0000000000d6', 0);
insert into public.wallet_transactions(broker_id, type, tokens, idempotency_key, note, created_by, created_at)
select b, 'CREDIT', t, 'seed-topup-' || b, 'Opening top-up', '00000000-0000-0000-0000-0000000000a1', now() - interval '60 days'
  from (values ('00000000-0000-0000-0000-0000000000d1'::uuid, 40), ('00000000-0000-0000-0000-0000000000d2'::uuid, 25),
               ('00000000-0000-0000-0000-0000000000d3'::uuid, 12), ('00000000-0000-0000-0000-0000000000d4'::uuid, 3),
               ('00000000-0000-0000-0000-0000000000d5'::uuid, 18)) v(b, t);
update public.wallets w set balance = x.t from (select broker_id, sum(tokens)::int t from public.wallet_transactions group by 1) x
 where x.broker_id = w.broker_id;

update public.app_config set demo_mode = true;

-- ---------- listings --------------------------------------------------------
create temp table seed_listing (
  n int, owner uuid, creator uuid, title text, ptype public.property_type, bhk int, area int,
  furn public.furnishing, rent int, locality text, city text, lat float8, lng float8,
  pref public.broker_preference, tags text[], status public.listing_status);

insert into seed_listing values
 ( 1,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1','The Paradise Palace','HOME',2,1200,'FULLY',35000,'Koramangala','Bangalore',12.9352,77.6245,'WITH_BROKER','{FAMILY,PARKING}','PUBLISHED'),
 ( 2,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1','Courtyard Residency','FLAT',3,1650,'SEMI',52000,'Koramangala','Bangalore',12.9279,77.6271,'WITH_BROKER','{FAMILY,PARKING,NEAR_METRO}','PUBLISHED'),
 ( 3,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c1','Sunlit Studio Nook','FLAT',1,620,'FULLY',22000,'Koramangala','Bangalore',12.9345,77.6190,'WITHOUT_BROKER','{NEAR_METRO}','PUBLISHED'),
 ( 4,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c2','Koramangala Commons','SHARED',4,1900,'FULLY',14000,'Koramangala','Bangalore',12.9368,77.6260,'WITH_BROKER','{NEAR_METRO}','PUBLISHED'),
 ( 5,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c1','Banyan Grove Villa','HOME',4,2800,'SEMI',95000,'Koramangala','Bangalore',12.9301,77.6302,'WITH_BROKER','{FAMILY,PARKING}','RENTED'),
 ( 6,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1','Lakeview Heights','FLAT',2,1100,'FULLY',38000,'HSR Layout','Bangalore',12.9116,77.6474,'WITH_BROKER','{FAMILY,PARKING}','PUBLISHED'),
 ( 7,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1','Sector 2 Garden Home','HOME',3,1500,'UNFURNISHED',42000,'HSR Layout','Bangalore',12.9081,77.6476,'WITHOUT_BROKER','{FAMILY,PARKING}','PUBLISHED'),
 ( 8,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c1','HSR Co-living Loft','SHARED',3,1400,'FULLY',12500,'HSR Layout','Bangalore',12.9141,77.6411,'WITH_BROKER','{}','PUBLISHED'),
 ( 9,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c1','Maple Court','FLAT',2,1050,'SEMI',31000,'HSR Layout','Bangalore',12.9170,77.6380,'WITH_BROKER','{PARKING}','PUBLISHED'),
 (10,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c1','Terrace Pavilion','FLAT',3,1750,'FULLY',58000,'HSR Layout','Bangalore',12.9105,77.6500,'WITH_BROKER','{FAMILY,PARKING}','PUBLISHED'),
 (11,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c2','The Indigo House','HOME',3,1800,'FULLY',72000,'Indiranagar','Bangalore',12.9719,77.6412,'WITH_BROKER','{FAMILY,PARKING,NEAR_METRO}','PUBLISHED'),
 (12,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c2','100 Feet Road Flat','FLAT',2,1150,'SEMI',45000,'Indiranagar','Bangalore',12.9784,77.6408,'WITH_BROKER','{NEAR_METRO}','PUBLISHED'),
 (13,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c2','Indiranagar Shared Suites','SHARED',3,1500,'FULLY',16500,'Indiranagar','Bangalore',12.9750,77.6380,'WITH_BROKER','{NEAR_METRO}','PUBLISHED'),
 (14,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c2','Cedar Lane Cottage','HOME',2,1300,'UNFURNISHED',39000,'Indiranagar','Bangalore',12.9690,77.6450,'WITHOUT_BROKER','{FAMILY}','INACTIVE'),
 (15,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c2','Tech Park Towers','FLAT',2,1250,'FULLY',33000,'Whitefield','Bangalore',12.9698,77.7500,'WITH_BROKER','{PARKING,NEAR_METRO}','PUBLISHED'),
 (16,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c2','Palm Meadows Villa','HOME',4,3200,'SEMI',88000,'Whitefield','Bangalore',12.9600,77.7400,'WITH_BROKER','{FAMILY,PARKING}','PUBLISHED'),
 (17,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c2','Brookfield Nest','FLAT',1,700,'FULLY',19000,'Whitefield','Bangalore',12.9650,77.7180,'WITHOUT_BROKER','{NEAR_METRO}','PUBLISHED'),
 (18,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c2','Varthur Lake Homes','FLAT',3,1600,'SEMI',36000,'Whitefield','Bangalore',12.9430,77.7470,'WITH_BROKER','{FAMILY,PARKING}','PUBLISHED'),
 (19,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c3','Golf Course Residences','FLAT',3,1950,'FULLY',68000,'Sector 42','Gurugram',28.4560,77.1000,'WITH_BROKER','{FAMILY,PARKING,NEAR_METRO}','PUBLISHED'),
 (20,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c3','Sector 42 Shared Flat','SHARED',3,1450,'FULLY',15000,'Sector 42','Gurugram',28.4580,77.0980,'WITH_BROKER','{NEAR_METRO}','PUBLISHED'),
 (21,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c3','Aravalli View Apartment','FLAT',2,1200,'SEMI',41000,'Sector 42','Gurugram',28.4540,77.1020,'WITHOUT_BROKER','{PARKING}','PUBLISHED'),
 (22,'00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c3','Dwarka Green Homes','FLAT',2,1000,'SEMI',24000,'Dwarka','Delhi',28.5921,77.0460,'WITH_BROKER','{FAMILY,NEAR_METRO}','PUBLISHED'),
 (23,'00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000c3','Sector 12 Family Flat','FLAT',3,1400,'UNFURNISHED',29000,'Dwarka','Delhi',28.5920,77.0410,'WITHOUT_BROKER','{FAMILY,PARKING,NEAR_METRO}','PUBLISHED'),
 (24,'00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000c3','Metro Edge Residency','FLAT',1,650,'FULLY',18500,'Dwarka','Delhi',28.5850,77.0500,'WITH_BROKER','{NEAR_METRO}','PUBLISHED');

do $$
declare
  s record; v_req uuid; v_asg uuid; v_listing uuid; i int; k int; v_room uuid;
  photos text[] := array[
    'photo-1502672260266-1c1ef2d93688','photo-1560448204-e02f11c3d0e2','photo-1522708323590-d24dbb6b0267',
    'photo-1493809842364-78817add7ffb','photo-1484154218962-a197022b5858','photo-1505691938895-1758d7feb511',
    'photo-1540518614846-7eded433c457','photo-1556909114-f6e7ad7d3136','photo-1600585154340-be6161a56a0c',
    'photo-1600596542815-ffad4c1539a9','photo-1600607687939-ce8a6c25118c','photo-1600566753190-17f0baa2a6c3',
    'photo-1586023492125-27b2c045efd7','photo-1512917774080-9991f1c4c750','photo-1564013799919-ab600027ffc6',
    'photo-1570129477492-45c003edd2be','photo-1583847268964-b28dc8f51f92','photo-1595526114035-0d45ed16cfbf',
    'photo-1552321554-5fefe8c9ef14','photo-1584622650111-993a426fbf0a','photo-1631049307264-da0ec9d70304',
    'photo-1617806118233-18e1de247200','photo-1567767292278-a4f21aa2d36e','photo-1554995207-c18c203602cb'];
  area_photos text[] := array['photo-1477959858617-67f85cf4f1df','photo-1596176530529-78163a4f7af2',
    'photo-1519501025264-65ba15a82390','photo-1587474260584-136574528ed5'];
  sections text[] := array['Living room','Bedroom','Kitchen','Bedroom','Bathroom','Balcony'];
  facing text[] := array['East','North-East','North','West','South-East'];
  u text := 'https://images.unsplash.com/';
  video text := 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
begin
  for s in select * from seed_listing order by n loop
    insert into public.owner_requests(owner_id, address_line, locality, city, pincode, lat, lng, property_type, bhk,
        available_from, preferred_onsite_datetime, broker_preference, status, created_at)
    values (s.owner, (10 + s.n) || ', ' || (array['5th Cross','2nd Main','12th Main','Main Road'])[1 + s.n % 4] || ', ' || s.locality,
        s.locality, s.city, case s.city when 'Bangalore' then '5600' || lpad((30 + s.n)::text, 2, '0')
                                        when 'Gurugram' then '122002' else '110075' end,
        s.lat, s.lng, s.ptype, s.bhk, current_date + (s.n % 20), now() - interval '40 days' + s.n * interval '1 day',
        s.pref, 'PUBLISHED', now() - interval '45 days' + s.n * interval '1 day')
    returning id into v_req;
    insert into public.creator_assignments(request_id, creator_id, dispatched_at, deadline, decision, responded_at, checklist,
        payment_mode, payment_reference, payment_collected_at, payment_amount, verification_notes, submitted_at)
    values (v_req, s.creator, now() - interval '44 days' + s.n * interval '1 day', now() - interval '44 days' + s.n * interval '1 day' + interval '1 hour',
        'ACCEPTED', now() - interval '44 days' + s.n * interval '1 day' + interval '12 minutes',
        '{"listing_created":true,"verification_done":true,"property_media_done":true,"area_media_done":true,"payment_collected":true}',
        case when s.n % 2 = 0 then 'UPI' else 'CASH' end::public.payment_mode,
        case when s.n % 2 = 0 then 'UPI' || (412000000000 + s.n * 7919)::text end,
        now() - interval '40 days' + s.n * interval '1 day', 1500,
        'Met the owner on-site. Matched the property documents, unit number and amenities with what is listed.',
        now() - interval '40 days' + s.n * interval '1 day')
    returning id into v_asg;
    update public.owner_requests set current_assignment_id = v_asg where id = v_req;

    insert into public.listings(request_id, creator_id, owner_id, title, display_type, property_type, bhk, area_sqft,
        furnishing, facing, parking, floor, total_floors, outdoor_spaces, building_amenities, in_unit_amenities,
        highlights, description, tags, rent_monthly, security_deposit, maintenance_one_time, broker_fee_one_time,
        booking_token_amount, available_from, address, locality, city, lat, lng, broker_preference, verification_flag,
        status, published_at, created_at)
    values (v_req, s.creator, s.owner, s.title,
        (case s.ptype when 'HOME' then 'Home' when 'FLAT' then 'Flat' else 'Shared flat' end) || ' in ' || s.city,
        s.ptype, s.bhk, s.area, s.furn, facing[1 + s.n % 5],
        case when 'PARKING' = any(s.tags) then '1 covered car + 1 bike' else 'Street parking only' end,
        1 + s.n % 9, 4 + s.n % 12, case when s.n % 3 = 0 then 'Private terrace' else 'Balcony' end,
        (array['Lift','Power backup','Security','Gym','Children''s play area','Clubhouse'])[1:3 + s.n % 4],
        (array['Wi-Fi','Washing machine','Refrigerator','Air conditioning','Geyser','Modular kitchen','Wardrobe','Microwave'])[1:4 + s.n % 5],
        jsonb_build_array(
          jsonb_build_object('title', 'Natural light all day', 'description', facing[1 + s.n % 5] || '-facing windows in the living room and bedrooms.'),
          jsonb_build_object('title', 'Quiet residential lane', 'description', 'Set back from the main road, with low traffic after 9 pm.'),
          jsonb_build_object('title', case when 'NEAR_METRO' = any(s.tags) then 'Walk to the metro' else 'Daily needs nearby' end,
                             'description', case when 'NEAR_METRO' = any(s.tags) then 'The nearest metro station is under 10 minutes on foot.'
                                                 else 'Groceries, pharmacy and cafés within a 5-minute walk.' end)),
        'Verified in person by a Dwello content creator. Well-kept ' || lower(s.ptype::text) || ' in ' || s.locality || '.',
        s.tags, s.rent, s.rent * (case when s.ptype = 'SHARED' then 2 else 3 end), 2000 + (s.n % 4) * 500,
        case when s.pref = 'WITH_BROKER' then s.rent / 2 else 0 end, 5000 + (s.n % 3) * 2500,
        current_date + (s.n % 20), (10 + s.n) || ', ' || s.locality || ', ' || s.city,
        s.locality, s.city, s.lat, s.lng, s.pref, true, 'DRAFT', null,
        now() - interval '40 days' + s.n * interval '1 day')
    returning id into v_listing;

    -- property photos: one per section, rotating through the pool; 1 walkthrough video
    for i in 1..6 loop
      insert into public.listing_media(listing_id, scope, media_type, section, storage_path, width, height, sort_order)
      values (v_listing, 'PROPERTY', 'PHOTO', sections[i],
              u || photos[1 + ((s.n * 5 + i * 7) % array_length(photos, 1))] || '?auto=format&fit=crop', 1600, 1200, i);
    end loop;
    insert into public.listing_media(listing_id, scope, media_type, section, storage_path, poster_path, sort_order)
    values (v_listing, 'PROPERTY', 'VIDEO', 'Walkthrough', video, u || photos[1 + s.n % 24] || '?auto=format&fit=crop', 10);
    insert into public.listing_media(listing_id, scope, media_type, section, storage_path, width, height, sort_order)
    values (v_listing, 'AREA', 'PHOTO', 'Area', u || area_photos[1 + s.n % 4] || '?auto=format&fit=crop', 1600, 1067, 20),
           (v_listing, 'AREA', 'PHOTO', 'Area', u || area_photos[1 + (s.n + 1) % 4] || '?auto=format&fit=crop', 1600, 1067, 21);
    insert into public.listing_media(listing_id, scope, media_type, section, storage_path, poster_path, sort_order)
    values (v_listing, 'AREA', 'VIDEO', 'Area', video, u || area_photos[1 + (s.n + 2) % 4] || '?auto=format&fit=crop', 22);

    if s.ptype = 'SHARED' then
      for k in 1..3 loop
        insert into public.rooms(listing_id, name, rent_monthly, security_deposit, one_time_charge, amenities, status, sort_order)
        values (v_listing, (array['Master Bedroom 1','Bedroom 2','Bedroom 3'])[k], s.rent + (3 - k) * 2500,
                (s.rent + (3 - k) * 2500) * 2, 1500,
                case k when 1 then array['Attached bathroom','Balcony','Air conditioning','Wardrobe']
                       when 2 then array['Attached bathroom','Study table','Wardrobe']
                       else array['Shared bathroom','Study table','Wardrobe'] end,
                case when s.n = 20 and k = 3 then 'OCCUPIED' else 'AVAILABLE' end, k)
        returning id into v_room;
        insert into public.listing_media(listing_id, room_id, scope, media_type, section, storage_path, width, height, sort_order)
        values (v_listing, v_room, 'PROPERTY', 'PHOTO', (array['Master Bedroom 1','Bedroom 2','Bedroom 3'])[k],
                u || photos[1 + ((s.n + k * 3) % 24)] || '?auto=format&fit=crop', 1600, 1200, 30 + k);
      end loop;
      update public.listings set rent_monthly = (select min(rent_monthly) from public.rooms where listing_id = v_listing)
       where id = v_listing;
    end if;

    update public.listings set status = s.status, published_at = now() - interval '40 days' + s.n * interval '1 day'
     where id = v_listing;
  end loop;
end $$;

-- ---------- broker performance history (backdated; drives varied metrics) ---
-- Past tenant visits per broker: (accepted, rejected, expired, avg response secs, visits handed off)
do $$
declare
  b record; i int; v_lead uuid; v_att uuid; v_res uuid; l record; d timestamptz; resp int; dec public.decision;
  v_tenant uuid; done boolean;
begin
  for b in select * from (values
      ('00000000-0000-0000-0000-0000000000d1'::uuid, 18, 2, 1, 120, 15),
      ('00000000-0000-0000-0000-0000000000d2'::uuid, 10, 4, 3, 420, 7),
      ('00000000-0000-0000-0000-0000000000d3'::uuid, 6, 6, 4, 600, 3),
      ('00000000-0000-0000-0000-0000000000d4'::uuid, 3, 1, 0, 240, 2),   -- 4 dispatches (< 5) → neutral 0.5s
      ('00000000-0000-0000-0000-0000000000d5'::uuid, 8, 1, 2, 300, 6),
      ('00000000-0000-0000-0000-0000000000d6'::uuid, 2, 5, 6, 780, 1)) x(id, acc, rej, exp, secs, ndone)
  loop
    for i in 1..(b.acc + b.rej + b.exp) loop
      select li.id, li.owner_id into l from public.listings li where li.status in ('PUBLISHED','RENTED')
        order by md5(b.id::text || i) limit 1;
      d := now() - ((5 + i * 3) || ' days')::interval;
      dec := case when i <= b.acc then 'ACCEPTED' when i <= b.acc + b.rej then 'REJECTED' else 'EXPIRED' end;
      done := dec = 'ACCEPTED' and i <= b.ndone;
      resp := greatest(30, b.secs + ((i * 37) % 120) - 60);
      v_tenant := ('00000000-0000-0000-0000-0000000000e' || (1 + i % 4))::uuid;
      insert into public.visit_reservations(listing_id, tenant_id, reserved_visit_datetime, unlock_at, status, created_at)
      values (l.id, v_tenant, d + interval '2 days', d, case when done then 'HANDED_OFF_OFFLINE' else 'CANCELLED' end::public.reservation_status, d)
      returning id into v_res;
      insert into public.leads(lead_type, listing_id, reservation_id, broker_id, status, accepted_at, created_at)
      values ('TENANT_LEAD', l.id, v_res, case when dec = 'ACCEPTED' then b.id end,
              case when dec = 'ACCEPTED' then 'ACCEPTED' else 'CANCELLED' end::public.lead_status,
              case when dec = 'ACCEPTED' then d + resp * interval '1 second' end, d)
      returning id into v_lead;
      insert into public.lead_attempts(lead_id, broker_id, rank_score, dispatched_at, deadline, decision, responded_at)
      values (v_lead, b.id, 0.5, d, d + interval '15 minutes', dec,
              case when dec = 'EXPIRED' then null else d + resp * interval '1 second' end)
      returning id into v_att;
      update public.leads set current_attempt_id = v_att where id = v_lead;
      if dec = 'ACCEPTED' then
        insert into public.wallet_transactions(broker_id, type, tokens, idempotency_key, note, created_by, created_at)
        values (b.id, 'CREDIT', 1, 'seed-hist-topup-' || v_lead, 'Top-up', '00000000-0000-0000-0000-0000000000a1', d - interval '1 hour');
        insert into public.wallet_transactions(broker_id, lead_id, type, tokens, idempotency_key, note, created_by, created_at)
        values (b.id, v_lead, 'DEBIT', 1, 'seed-hist-' || v_lead, 'Accepted TENANT_LEAD', b.id, d + resp * interval '1 second');
        insert into public.calendar_events(lead_id, reservation_id, listing_id, owner_id, broker_id, tenant_id, event_type,
               scheduled_datetime, status, visitor_summary, owner_notified_flag, unlocked_4hr_flag, created_at)
        values (v_lead, v_res, l.id, l.owner_id, b.id, v_tenant, 'TENANT_VISIT', d + interval '2 days',
               case when done then 'HANDED_OFF_OFFLINE' else 'CANCELLED' end::public.event_status,
               public.visitor_summary(b.id, v_tenant), true, done, d);
      end if;
    end loop;
    perform public.refresh_broker_metrics(b.id);
  end loop;
end $$;

-- ---------- live scenarios via the real RPCs ---------------------------------
create or replace function pg_temp.act_as(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p::text, true), set_config('request.jwt.claims',
         jsonb_build_object('sub', p, 'role', 'authenticated')::text, true) $$;
create or replace function pg_temp.slot(p_days int, p_hour int, p_min int default 0) returns timestamptz language sql as $$
  select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + make_interval(days => p_days, hours => p_hour, mins => p_min))
          at time zone 'Asia/Kolkata') $$;
create or replace function pg_temp.lid(p_title text) returns uuid language sql as $$
  select id from public.listings where title = p_title $$;
create or replace function pg_temp.pending_attempt(p_listing uuid) returns public.lead_attempts language sql as $$
  select a.* from public.lead_attempts a join public.leads l on l.id = a.lead_id
   where l.listing_id = p_listing and a.decision = 'PENDING' order by a.dispatched_at desc limit 1 $$;

do $$
declare
  t1 uuid := '00000000-0000-0000-0000-0000000000e1'; t2 uuid := '00000000-0000-0000-0000-0000000000e2';
  t3 uuid := '00000000-0000-0000-0000-0000000000e3'; t4 uuid := '00000000-0000-0000-0000-0000000000e4';
  o1 uuid := '00000000-0000-0000-0000-0000000000b1'; o2 uuid := '00000000-0000-0000-0000-0000000000b2';
  o3 uuid := '00000000-0000-0000-0000-0000000000b3';
  c1 uuid := '00000000-0000-0000-0000-0000000000c1'; c2 uuid := '00000000-0000-0000-0000-0000000000c2';
  r public.visit_reservations; a public.lead_attempts; res jsonb; e uuid; th uuid; v_req public.owner_requests;
  v_lead uuid; v_room uuid; x record;
begin
  -- House/Owner leads for With-Broker listings (BR-007). Most accepted → listing gets an assigned broker.
  for x in select id, title from public.listings where broker_preference = 'WITH_BROKER' and status = 'PUBLISHED'
            order by title loop
    v_lead := public.create_lead(x.id, 'HOUSE_OWNER_LEAD', null);
    a := pg_temp.pending_attempt(x.id);
    if a.id is not null and x.title not in ('Terrace Pavilion', 'Metro Edge Residency', 'Palm Meadows Villa') then
      perform pg_temp.act_as(a.broker_id);
      res := public.accept_lead(a.id, 'seed-accept-' || a.id);
      perform public.schedule_visit((res->>'event_id')::uuid, pg_temp.slot(3 + (abs(hashtext(x.title)) % 5), 11));
    end if;
  end loop;
  -- Terrace Pavilion: house lead left PENDING (live countdown in the agent inbox).
  -- Palm Meadows Villa: first broker rejected → offered to the next one.
  a := pg_temp.pending_attempt(pg_temp.lid('Palm Meadows Villa'));
  if a.id is not null then perform pg_temp.act_as(a.broker_id); perform public.reject_lead(a.id, 'Fully booked this week'); end if;

  -- T1 Ananya · FINDING_AGENT: just reserved, offer pending with a broker
  perform pg_temp.act_as(t1);
  r := public.reserve_visit(pg_temp.lid('Lakeview Heights'), pg_temp.slot(2, 17));

  -- T1 · SCHEDULED (agent accepted + scheduled; contact unlocks 4h before)
  r := public.reserve_visit(pg_temp.lid('The Paradise Palace'), pg_temp.slot(3, 11));
  a := (select pg_temp.pending_attempt(pg_temp.lid('The Paradise Palace')));
  perform pg_temp.act_as(a.broker_id);
  res := public.accept_lead(a.id, 'seed-accept-' || a.id);
  perform public.schedule_visit((res->>'event_id')::uuid, pg_temp.slot(3, 11, 30));
  insert into public.messages(thread_id, sender_id, body) values ((res->>'thread_id')::uuid, a.broker_id,
    'Hi Ananya, I''ve confirmed your visit to The Paradise Palace. See you there!');
  perform pg_temp.act_as(t1);
  insert into public.messages(thread_id, sender_id, body) values ((res->>'thread_id')::uuid, t1,
    'Thanks! Is the parking covered? Also my number is 98450 12345 if needed.');  -- masked by trigger

  -- T1 · Without-Broker reservation → no lead/tokens; tenant↔owner thread; owner confirms the time (DRAFT event)
  r := public.reserve_visit(pg_temp.lid('Sunlit Studio Nook'), pg_temp.slot(4, 10));

  -- T2 Rohan · AGENT_ASSIGNED (accepted, not yet scheduled)
  perform pg_temp.act_as(t2);
  r := public.reserve_visit(pg_temp.lid('The Indigo House'), pg_temp.slot(5, 16));
  a := pg_temp.pending_attempt(pg_temp.lid('The Indigo House'));
  perform pg_temp.act_as(a.broker_id);
  res := public.accept_lead(a.id, 'seed-accept-' || a.id);

  -- T2 · shared flat room reservation, still finding an agent
  perform pg_temp.act_as(t2);
  select id into v_room from public.rooms where listing_id = pg_temp.lid('Koramangala Commons') order by sort_order limit 1;
  r := public.reserve_visit(pg_temp.lid('Koramangala Commons'), pg_temp.slot(2, 12), v_room);

  -- T3 Kavya · UNLOCKED: accepted, then visit moved to < 4h away
  perform pg_temp.act_as(t3);
  r := public.reserve_visit(pg_temp.lid('Tech Park Towers'), pg_temp.slot(2, 15));
  a := pg_temp.pending_attempt(pg_temp.lid('Tech Park Towers'));
  perform pg_temp.act_as(a.broker_id);
  res := public.accept_lead(a.id, 'seed-accept-' || a.id);
  update public.visit_reservations set reserved_visit_datetime = date_trunc('hour', now()) + interval '3 hours', status = 'SCHEDULED' where id = r.id;
  update public.calendar_events set scheduled_datetime = date_trunc('hour', now()) + interval '3 hours', status = 'SCHEDULED'
   where id = (res->>'event_id')::uuid;
  perform public.process_calendar();
  insert into public.messages(thread_id, sender_id, body) values ((res->>'thread_id')::uuid, a.broker_id,
    'Contact details are now shared. Call me on +91 98000 00033 when you reach the gate.');

  -- T3 · UNASSIGNED: Dwarka is only served by an agent with 0 tokens (BR-010 skip)
  perform pg_temp.act_as(t3);
  r := public.reserve_visit(pg_temp.lid('Dwarka Green Homes'), pg_temp.slot(6, 11));

  -- T4 Aditya · HANDED_OFF_OFFLINE: visit already happened
  perform pg_temp.act_as(t4);
  r := public.reserve_visit(pg_temp.lid('Maple Court'), pg_temp.slot(2, 10));
  a := pg_temp.pending_attempt(pg_temp.lid('Maple Court'));
  perform pg_temp.act_as(a.broker_id);
  res := public.accept_lead(a.id, 'seed-accept-' || a.id);
  update public.visit_reservations set reserved_visit_datetime = now() - interval '1 day' where id = r.id;
  update public.calendar_events set scheduled_datetime = now() - interval '1 day', status = 'SCHEDULED'
   where id = (res->>'event_id')::uuid;
  perform public.process_calendar(); perform public.process_calendar();
  insert into public.messages(thread_id, sender_id, body, created_at) values ((res->>'thread_id')::uuid, t4,
    'Thanks for showing the flat yesterday, I''ll get back by the weekend.', now() - interval '20 hours');

  -- T4 · reservation on a listing that was later RENTED → teal "found a tenant" notice (S10)
  update public.listings set status = 'PUBLISHED' where title = 'Banyan Grove Villa';
  perform pg_temp.act_as(t4);
  r := public.reserve_visit(pg_temp.lid('Banyan Grove Villa'), pg_temp.slot(4, 18));
  a := pg_temp.pending_attempt(pg_temp.lid('Banyan Grove Villa'));
  if a.id is not null then
    perform pg_temp.act_as(a.broker_id);
    res := public.accept_lead(a.id, 'seed-accept-' || a.id);
    insert into public.messages(thread_id, sender_id, body) values ((res->>'thread_id')::uuid, a.broker_id,
      'Hi Aditya, quick heads-up: the owner may close this one soon.');
  end if;
  perform pg_temp.act_as(o3);
  perform public.owner_set_listing_status(pg_temp.lid('Banyan Grove Villa'), 'RENTED');

  -- T4 · CANCELLED reservation
  perform pg_temp.act_as(t4);
  r := public.reserve_visit(pg_temp.lid('Courtyard Residency'), pg_temp.slot(7, 13));
  perform public.cancel_reservation(r.id);

  -- ---------- owner requests in every status ----------
  perform pg_temp.act_as(o1);
  -- DISPATCHING: offered to a creator, countdown running
  v_req := public.submit_owner_request('14, 3rd Cross, 6th Block', 'Koramangala', 'Bangalore', '560095', 'FLAT', 2,
             current_date + 10, pg_temp.slot(2, 11), 'WITH_BROKER', 12.9340, 77.6150);
  -- CREATOR_ASSIGNED: accepted by creator 1, draft listing in progress
  v_req := public.submit_owner_request('221, 27th Main, Sector 1', 'HSR Layout', 'Bangalore', '560102', 'HOME', 3,
             current_date + 15, pg_temp.slot(1, 15), 'WITHOUT_BROKER', 12.9200, 77.6500);
  perform pg_temp.act_as((select creator_id from public.creator_assignments where id = v_req.current_assignment_id));
  perform public.creator_respond(v_req.current_assignment_id, true);
  perform public.creator_save_listing(v_req.current_assignment_id, jsonb_build_object(
    'title', 'Sector 1 Corner House', 'display_type', 'Home in Bangalore', 'area_sqft', 1700, 'furnishing', 'SEMI',
    'rent_monthly', 48000, 'security_deposit', 150000,
    'highlights', jsonb_build_array(jsonb_build_object('title','Corner plot','description','Light from three sides.'))));
  perform public.creator_mark_verified(v_req.current_assignment_id, 'Owner ID and property tax receipt checked.',
    '{"owner_identity": true, "address_matches": true, "terms_confirmed": true}'::jsonb);
  -- 2 of 5 property photos so far (task 3 shows progress); no area media yet.
  insert into public.listing_media(listing_id, scope, media_type, section, storage_path, width, height, sort_order)
  select l.id, 'PROPERTY', 'PHOTO', ph.section, 'https://images.unsplash.com/' || ph.photo || '?auto=format&fit=crop', 1600, 1200, ph.n
    from public.listings l, (values (1, 'Living room', 'photo-1586023492125-27b2c045efd7'),
                                    (2, 'Kitchen', 'photo-1556909114-f6e7ad7d3136')) as ph(n, section, photo)
   where l.request_id = v_req.id;
  perform pg_temp.act_as(o2);
  -- UNASSIGNED: the only Gurugram creator is unavailable → admin queue
  v_req := public.submit_owner_request('B-402, Palm Springs', 'Sector 42', 'Gurugram', '122002', 'FLAT', 3,
             current_date + 20, pg_temp.slot(3, 12), 'WITH_BROKER', 28.4570, 77.0990);
  -- CANCELLED
  v_req := public.submit_owner_request('9, 8th Main', 'Indiranagar', 'Bangalore', '560038', 'FLAT', 1,
             current_date + 5, pg_temp.slot(2, 16), 'WITHOUT_BROKER', null, null);
  perform public.cancel_owner_request(v_req.id);

  -- ---------- favourites (S03 pills) ----------
  insert into public.favourites(user_id, listing_id, archived) values
    -- Pills are derived (FavouritesDrawer): Contacted = reservation REQUESTED/FINDING_AGENT/AGENT_ASSIGNED,
    -- Visit Scheduled = calendar event SCHEDULED/UNLOCKED, No longer available = RENTED/INACTIVE.
    (t1, pg_temp.lid('Lakeview Heights'), false),      -- Contacted (FINDING_AGENT)
    (t1, pg_temp.lid('The Paradise Palace'), false),   -- Visit Scheduled (agent scheduled)
    (t1, pg_temp.lid('Sunlit Studio Nook'), false),    -- Contacted (owner hasn't confirmed yet)
    (t1, pg_temp.lid('Banyan Grove Villa'), false),    -- No longer available
    (t1, pg_temp.lid('Golf Course Residences'), false),
    (t1, pg_temp.lid('HSR Co-living Loft'), false),
    (t1, pg_temp.lid('Cedar Lane Cottage'), true),     -- archived
    (t4, pg_temp.lid('Banyan Grove Villa'), false);

  -- ---------- moderation samples ----------
  insert into public.blocks(blocker_id, blocked_id) values (t2, '00000000-0000-0000-0000-0000000000d6');
  insert into public.reports(reporter_id, listing_id, reason, details)
  values (t3, pg_temp.lid('Metro Edge Residency'), 'FAKE_LISTING', 'Photos look different from the building I saw on the map.');
end $$;

-- Keep demo-friendly response window; admin can lower it to 1–5 min while demo_mode is on.
update public.app_config set broker_response_window_minutes = 15;
