import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
    import.meta.env.SUPABASE_URL,
    import.meta.env.SUPABASE_ANON_KEY,
    {
        auth: {
            flowType: "pkce"
        }
    }
);

// The shared client holds the session of whichever request came last, so a password is changed
// with a client of its own. It also does not use PKCE, as the verifier of a recovery link would
// have to outlive the serverless instance that sent it
export const createRecoveryClient = () => createClient(
    import.meta.env.SUPABASE_URL,
    import.meta.env.SUPABASE_ANON_KEY,
    {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    }
);
