// Conti in Comune — Edge Function "cic-push"
// Invia una notifica Web Push agli altri dispositivi del gruppo quando
// viene creata una spesa o un rimborso.
//
// Deploy (una volta sola, dalla dashboard Supabase):
//   Edge Functions > Deploy a new function > nome: cic-push
//   incolla tutto questo file e fai Deploy. Lascia attiva la verifica JWT:
//   l'app chiama con la anon key.
// Secret da impostare (Edge Functions > Secrets):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:tuamail)
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY sono già nell'ambiente.
//
// Sicurezza: il testo della notifica è costruito QUI dai dati nel database
// (mai da testo libero del chiamante). Serve il codice invito del gruppo e
// la voce deve esistere davvero. Ogni voce genera una sola tornata di
// notifiche (tabella cic_push_sent) e chi l'ha inserita non viene avvisato.
import webpush from "npm:web-push@3.6.7";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const VAPID_PUBLIC = Deno.env.get("VAPID_PUBLIC_KEY") || "";
const VAPID_PRIVATE = Deno.env.get("VAPID_PRIVATE_KEY") || "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") || "mailto:conti-in-comune@example.com";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

async function rest(path: string, init: RequestInit = {}) {
  const res = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: "Bearer " + SERVICE_KEY,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  return { ok: res.ok, status: res.status, data };
}

function fmtMoney(cents: number, currency: string) {
  try {
    return (cents / 100).toLocaleString("it-IT", { style: "currency", currency: currency || "EUR" });
  } catch {
    return (cents / 100).toFixed(2).replace(".", ",") + " " + (currency || "EUR");
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  if (!VAPID_PUBLIC || !VAPID_PRIVATE) return json({ error: "VAPID secret mancanti" }, 500);

  let payload: { code?: string; kind?: string; itemId?: string; deviceId?: string };
  try { payload = await req.json(); } catch { return json({ error: "json" }, 400); }
  const code = String(payload.code || "").trim().toUpperCase();
  const kind = payload.kind === "payment" ? "payment" : "expense";
  const itemId = String(payload.itemId || "");
  const senderDevice = String(payload.deviceId || "");
  if (!code || !/^[0-9a-f-]{36}$/i.test(itemId)) return json({ error: "parametri" }, 400);

  // Gruppo dal codice invito
  const g = await rest("cic_groups?invite_code=eq." + encodeURIComponent(code) +
    "&select=id,name,base_currency,invite_code");
  if (!g.ok || !g.data?.length) return json({ error: "gruppo non trovato" }, 404);
  const group = g.data[0];

  // La voce deve esistere davvero in quel gruppo; testo costruito dal DB.
  let title = "Conti in Comune — " + group.name;
  let body = "";
  if (kind === "expense") {
    const e = await rest("cic_expenses?id=eq." + itemId + "&group_id=eq." + group.id +
      "&select=description,amount_cents,payer_id");
    if (!e.ok || !e.data?.length) return json({ error: "spesa non trovata" }, 404);
    const exp = e.data[0];
    const m = await rest("cic_members?id=eq." + exp.payer_id + "&select=name");
    const payer = m.data?.[0]?.name || "Qualcuno";
    body = payer + " ha aggiunto: " + exp.description + " · " +
      fmtMoney(exp.amount_cents, group.base_currency || "EUR");
  } else {
    const p = await rest("cic_payments?id=eq." + itemId + "&group_id=eq." + group.id +
      "&select=amount_cents,from_id,to_id,currency,note");
    if (!p.ok || !p.data?.length) return json({ error: "rimborso non trovato" }, 404);
    const pay = p.data[0];
    const m = await rest("cic_members?group_id=eq." + group.id + "&select=id,name");
    const name = (id: string) => (m.data || []).find((x: any) => x.id === id)?.name || "Qualcuno";
    body = "Rimborso: " + name(pay.from_id) + " → " + name(pay.to_id) + " · " +
      fmtMoney(pay.amount_cents, pay.currency || group.base_currency || "EUR") +
      (pay.note ? " · " + pay.note : "");
  }

  // Anti-duplicato: prenota l'invio per questa voce; se già fatto, stop.
  const claim = await rest("cic_push_sent", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ group_id: group.id, item_id: itemId, kind }),
  });
  if (!claim.ok) return json({ ok: true, skipped: "già notificato" });

  // Iscrizioni degli altri dispositivi
  const subs = await rest("cic_push_subscriptions?group_id=eq." + group.id +
    "&select=id,device_id,endpoint,p256dh,auth");
  const targets = (subs.data || []).filter((s: any) => s.device_id !== senderDevice);
  if (!targets.length) return json({ ok: true, sent: 0 });

  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);
  const message = JSON.stringify({
    title,
    body,
    url: "./?code=" + encodeURIComponent(group.invite_code),
    tag: "cic-" + itemId,
  });

  let sent = 0;
  await Promise.all(targets.map(async (s: any) => {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        message,
        { TTL: 60 * 60 * 24 }
      );
      sent++;
    } catch (err: any) {
      // Iscrizione scaduta/revocata: rimuovila.
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await rest("cic_push_subscriptions?id=eq." + s.id, { method: "DELETE" });
      }
    }
  }));

  return json({ ok: true, sent });
});
