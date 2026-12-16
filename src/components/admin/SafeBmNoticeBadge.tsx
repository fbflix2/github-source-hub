import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

type Notice = { entity_id: string; notice_at: string; notice_status: "sent" | "delivered" | "read" | "replied"; notice_kind: "expired" | "restricted" };

export function useSafeBmNoticeBadges(ids: string[], byClient: boolean, revision = 0) {
  const key = Array.from(new Set(ids.filter(Boolean))).sort().join(",");
  const [snapshot, setSnapshot] = useState<{ key: string; notices: Record<string, Notice>; failed: boolean }>({ key: "", notices: {}, failed: false });
  useEffect(() => {
    if (!key) return;
    let active = true;
    const fetch = async () => {
      try {
        const members = key.split(",");
        const records: Notice[] = [];
        for (let pos = 0; pos < members.length; pos += 150) {
          if (!active) return;
          const { data, error } = await (supabase as any).rpc("safebm_notice_badges", { p_ids: members.slice(pos, pos + 150), p_by_client: byClient });
          if (error) throw error;
          records.push(...(data ?? []));
        }
        if (active) setSnapshot({ key, notices: Object.fromEntries(records.map(r => [r.entity_id, r])), failed: false });
      } catch {
        if (active) setSnapshot({ key, notices: {}, failed: true });
      }
    };
    void fetch();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void fetch(); }, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [key, byClient, revision]);
  return snapshot.key === key ? snapshot : { notices: {}, failed: false };
}

const dateFormat = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" });
const label = { sent: "enviado", delivered: "entregue", read: "lido", replied: "respondido" };

export function SafeBmNoticeBadge({ notice }: { notice?: Notice }) {
  if (!notice || !label[notice.notice_status]) return null;
  const kind = notice.notice_kind === "restricted" ? "Restrição da BM" : "Vencimento Safe BM";
  return <span className="inline-flex max-w-full flex-wrap items-center gap-x-1 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-400" title={kind + " · horário de Brasília"}>
    <span>{notice.notice_kind === "restricted" ? "Safe BM: restrição" : "Safe BM: vencimento"} · aviso {label[notice.notice_status]}</span>
    {notice.notice_at && <time dateTime={notice.notice_at}>· {dateFormat.format(new Date(notice.notice_at))}</time>}
  </span>;
}
