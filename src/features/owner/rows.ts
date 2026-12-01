import { unwrap } from '@/lib/supabase';

/** unwrap() for queries that always return rows on success (lists, .single()). */
export function must<T>(res: { data: T; error: { message: string; code?: string } | null }): NonNullable<T> {
  return unwrap(res) as NonNullable<T>;
}
