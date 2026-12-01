import { createClient } from '@supabase/supabase-js'
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config'

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)

/** Throw on a Supabase error so callers can use try/catch; return the data otherwise. */
export function unwrap(res) {
  if (res.error) throw new Error(res.error.message)
  return res.data
}
