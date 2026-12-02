import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

const HEARTBEAT_INTERVAL = 60_000; // 60 seconds
const ONLINE_THRESHOLD = 150_000; // 150 seconds — if no heartbeat within this, consider offline

// Global state
let globalOnlineIds = new Set<string>();
const listeners = new Set<(ids: Set<string>) => void>();

function notifyAll() {
  const snapshot = new Set(globalOnlineIds);
  listeners.forEach((fn) => fn(snapshot));
}

/**
 * Sends a heartbeat to the user_presence table so other users know we're online.
 * Uses upsert — creates the row on first call, updates on subsequent calls.
 */
async function sendHeartbeat(userId: string) {
  try {
    await supabase
      .from("user_presence")
      .upsert(
        {
          user_id: userId,
          is_online: true,
          last_seen_at: new Date().toISOString(),
          last_path: typeof window !== "undefined" ? window.location.pathname : null,
        },
        { onConflict: "user_id" }
      );
  } catch (err) {
    console.warn("[presence] heartbeat failed:", err);
  }
}

/**
 * Hook that sends heartbeats to the user_presence table.
 * Only verified staff send heartbeats.
 */
export function useTeamPresenceTracker(userId: string | undefined) {
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let staff = false;
    let busy = false;
    let lastSent = 0;
    const tick = async () => {
      if (cancelled || busy || document.visibilityState !== "visible") return;
      if (Date.now() - lastSent < HEARTBEAT_INTERVAL) return;
      busy = true;
      try {
        const { data, error } = await supabase.from("user_roles")
          .select("role").eq("user_id", userId).in("role", ["admin", "moderator"]);
        staff = !error && !!data?.length;
        if (!cancelled && staff && document.visibilityState === "visible") {
          lastSent = Date.now();
          await sendHeartbeat(userId);
        }
      } finally { busy = false; }
    };
    const run = () => { void tick().catch(err => console.warn("[presence]", err)); };
    run();
    const interval = setInterval(run, HEARTBEAT_INTERVAL);
    document.addEventListener("visibilitychange", run);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", run);
    };
  }, [userId]);
}

/**
 * Hook to get online team member IDs.
 * Polls the user_presence table for staff members who sent a heartbeat recently.
 */
export function useOnlineUsers(): Set<string> {
  const [online, setOnline] = useState<Set<string>>(() => new Set(globalOnlineIds));

  useEffect(() => {
    const handler = (ids: Set<string>) => setOnline(ids);
    listeners.add(handler);

    // Fetch immediately + poll every 30s
    const fetchOnline = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        // Get all staff user IDs
        const { data: roles } = await supabase
          .from("user_roles")
          .select("user_id")
          .in("role", ["admin", "moderator"]);

        if (!roles || roles.length === 0) return;
        const staffIds = roles.map((r) => r.user_id);

        // Get their presence
        const threshold = new Date(Date.now() - ONLINE_THRESHOLD).toISOString();
        const { data: presences } = await supabase
          .from("user_presence")
          .select("user_id")
          .in("user_id", staffIds)
          .eq("is_online", true)
          .gte("last_seen_at", threshold);

        const newOnline = new Set((presences || []).map((p: any) => p.user_id));
        globalOnlineIds = newOnline;
        notifyAll();
      } catch (err) {
        console.warn("[presence] fetch failed:", err);
      }
    };

    fetchOnline();
    const pollId = setInterval(fetchOnline, 30_000);

    return () => {
      listeners.delete(handler);
      clearInterval(pollId);
    };
  }, []);

  return online;
}
