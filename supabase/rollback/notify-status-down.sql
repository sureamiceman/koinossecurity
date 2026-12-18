-- Undo 2.4.0's database addition (run in the Supabase SQL editor after
-- reverting the app). Removes the function behind the "Notifications on /
-- off" line in Manage users. Nobody's notifications are affected.
drop function if exists public.push_devices_summary();
